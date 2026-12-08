/**
 * Raw-body reference upload (the Workers UI path): the request body streams straight into
 * R2 through a FixedLengthStream with the declared content-length, so a 100 MB video ref
 * never fills the 128 MB isolate. Magic bytes are validated from the first chunks before
 * the rest is forwarded; images (<= 7 MB send limit) buffer once for full validation.
 */
import { classifyUpload, avMagicMatches, MIME_BY_EXT, SEND_MAX_BYTES, type TaskKind } from "../../../src/server/ref-media-validation.ts";
import type { RefRole } from "../../../src/server/video-mode-detection.ts";
import type { RefJson } from "../../../src/server/ref-store.ts";
import { HttpError } from "../lib/http.ts";
import { first, newId } from "../lib/d1.ts";
import { assetKey, putStream } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";
import { addRefBytes, assertRoomForRef, persistRefRow, refRelPath, rowsFor, uploadCap, SENDABLE_IMAGE_MESSAGE } from "./refs.ts";

const SNIFF_BYTES = 64 * 1024;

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
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

/**
 * Forwards the body unchanged, but holds the first chunks until the magic-byte check passes.
 * A mismatch errors the stream (the R2 put fails and the partial object is deleted); the
 * error is also handed to `onError` so the caller can answer 400 instead of a generic 500.
 */
function sniffMagicStream(body: ReadableStream<Uint8Array>, ext: string, media: string, onError: (err: HttpError) => void): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let checked = false;
  /** Null when the prefix looks like the claimed format; otherwise the 400 to answer with. */
  const check = (): HttpError | null => {
    const buf = new Uint8Array(pendingBytes);
    let off = 0;
    for (const c of pending) { buf.set(c, off); off += c.byteLength; }
    if (avMagicMatches(buf, ext)) return null;
    const err = new HttpError(400, `File content is not a valid ${ext.toUpperCase()} ${media} file`);
    onError(err);
    return err;
  };
  const flush = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    for (const c of pending) controller.enqueue(c);
    pending = [];
    pendingBytes = 0;
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          if (!checked) check(); // a short file that fails the check ends the pipe early
          flush(controller);
          controller.close();
          return;
        }
        pending.push(value);
        pendingBytes += value.byteLength;
        if (!checked && pendingBytes >= SNIFF_BYTES) {
          if (check()) {
            // Bad magic: stop reading the request body and end the pipe early. The
            // FixedLengthStream then fails the R2 put; the caller answers the stored 400.
            await reader.cancel().catch(() => undefined);
            controller.close();
            return;
          }
          checked = true;
        }
        if (checked) { flush(controller); return; }
      }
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
    if (declaredBytes > SEND_MAX_BYTES) throw new HttpError(400, SENDABLE_IMAGE_MESSAGE);
    return addRefBytes(ctx, pid, tid, filename, await readBodyCapped(body, SEND_MAX_BYTES), { kind, role });
  }
  if (!(await first(ctx.db, "SELECT 1 FROM tasks WHERE id = ?", tid))) throw new HttpError(404, "Task not found");
  assertRoomForRef(kind, await rowsFor(ctx, tid), declaredBytes);
  const id = newId("r");
  const rel = refRelPath(pid, tid, id, upload.ext);
  let sniffError: HttpError | null = null;
  const validated = sniffMagicStream(body, upload.ext, upload.media, (err) => { sniffError = err; });
  try {
    await putStream(ctx.media, assetKey(rel), validated, MIME_BY_EXT[upload.ext], declaredBytes);
  } catch (err) {
    await ctx.media.delete(assetKey(rel));
    throw sniffError ?? err;
  }
  return persistRefRow(ctx, tid, id, rel, filename, declaredBytes, upload.media, upload.ext, { kind, role });
}
