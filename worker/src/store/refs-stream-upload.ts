/**
 * Raw-body reference upload (the Workers UI path): video refs validate their magic bytes from
 * a bounded prefix BEFORE any R2 object exists, then stream prefix + remainder into R2 through
 * a FixedLengthStream with the declared content-length, so a 100 MB ref never fills the 128 MB
 * isolate. Rejecting before the put means no cut-short FixedLengthStream and no orphan; images
 * (<= 7 MB send limit) buffer once for full validation.
 */
import { classifyUpload, avMagicMatches, MIME_BY_EXT, SEND_MAX_BYTES, type TaskKind } from "../../../src/server/ref-media-validation.ts";
import type { RefRole } from "../../../src/server/video-mode-detection.ts";
import type { RefJson } from "../../../src/server/ref-store.ts";
import { HttpError } from "../lib/http.ts";
import { first, newId } from "../lib/d1.ts";
import { assetKey, putStream } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";
import { addRefBytes, assertRoomForRef, persistRefRow, refRelPath, rowsFor, uploadCap, SENDABLE_IMAGE_MESSAGE } from "./refs.ts";

export const SNIFF_BYTES = 64 * 1024;

export function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

/** Consumes a body fully so no read can survive the response (bounded error paths only). */
export async function drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  for (;;) { const { done } = await reader.read(); if (done) break; }
}

/** Reads a body into memory with a hard cap (images only); oversized bodies are cut off. */
async function readBodyCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(400, SENDABLE_IMAGE_MESSAGE);
    }
    chunks.push(value);
  }
  return concat(chunks, total);
}

/** Yields the validated prefix first, then pulls the remainder of the request body. */
export function prefixThenReader(prefix: Uint8Array, reader: ReadableStreamDefaultReader<Uint8Array>): ReadableStream<Uint8Array> {
  let sentPrefix = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sentPrefix) {
        sentPrefix = true;
        if (prefix.byteLength) controller.enqueue(prefix);
        return;
      }
      const { done, value } = await reader.read();
      if (done) { controller.close(); return; }
      controller.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}

/** Stores one streamed reference; `declaredBytes` is the request's content-length. */
export async function addRefStream(ctx: WorkerContext, pid: string, tid: string, body: ReadableStream<Uint8Array>, filename: string, role: RefRole, declaredBytes: number, kind: TaskKind): Promise<RefJson> {
  const upload = classifyUpload(kind, filename, role);
  const cap = uploadCap(upload.media);
  if (declaredBytes > cap) throw new HttpError(413, `Reference ${upload.media} exceeds ${cap / 1024 / 1024}MB`);
  if (upload.media === "image") {
    if (declaredBytes > SEND_MAX_BYTES) {
      await drain(body.getReader()); // bounded (image cap): consume before the 400 response
      throw new HttpError(400, SENDABLE_IMAGE_MESSAGE);
    }
    return addRefBytes(ctx, pid, tid, filename, await readBodyCapped(body, SEND_MAX_BYTES), { kind, role });
  }
  if (!(await first(ctx.db, "SELECT 1 FROM tasks WHERE id = ?", tid))) throw new HttpError(404, "Task not found");
  assertRoomForRef(kind, await rowsFor(ctx, tid), declaredBytes);
  const id = newId("r");
  const rel = refRelPath(pid, tid, id, upload.ext);
  await putSniffed(ctx, rel, body, upload.ext, upload.media, declaredBytes);
  return persistRefRow(ctx, tid, id, rel, filename, declaredBytes, upload.media, upload.ext, { kind, role });
}

/**
 * Streams an audio/video body into R2. The magic is validated from a bounded prefix before any
 * object exists: a mismatch is a 400 with the body consumed, so no read survives the response
 * and there is no partial object to clean up.
 */
export async function putSniffed(ctx: WorkerContext, rel: string, body: ReadableStream<Uint8Array>, ext: string, media: string, declaredBytes: number): Promise<void> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let headBytes = 0;
  while (headBytes < SNIFF_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    headBytes += value.byteLength;
  }
  const head = concat(chunks, headBytes);
  if (!avMagicMatches(head, ext)) {
    await drain(reader); // consume the rest so no read survives the 400 response
    throw new HttpError(400, `File content is not a valid ${ext.toUpperCase()} ${media} file`);
  }
  try {
    await putStream(ctx.media, assetKey(rel), prefixThenReader(head, reader), MIME_BY_EXT[ext], declaredBytes);
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await ctx.media.delete(assetKey(rel));
    throw err;
  }
}
