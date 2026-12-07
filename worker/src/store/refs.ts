/**
 * Reference files: metadata in D1, bytes in R2 under assets/projects/<pid>/tasks/<tid>/refs/.
 * Async port of src/server/ref-store.ts. The Worker cannot run sharp, so image uploads are
 * validated against Model Studio's send limits up front instead of being resized server-side.
 */
import type { RefJson } from "../../../src/server/ref-store.ts";
import {
  classifyUpload, avMagicMatches, MIME_BY_EXT, MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES, MAX_AUDIO_UPLOAD_BYTES,
  MAX_IMAGE_TASK_REFS, MAX_IMAGE_TASK_TOTAL_BYTES, MAX_VIDEO_TASK_REFS, MAX_VIDEO_TASK_TOTAL_BYTES,
  SEND_MAX_BYTES, SEND_MAX_SIDE, SEND_MAX_ASPECT, type TaskKind,
} from "../../../src/server/ref-media-validation.ts";
import type { RefRole } from "../../../src/server/video-mode-detection.ts";
import type { VideoMedia } from "../../../src/server/video-catalog-store.ts";
import { readImageInfo } from "../../../src/server/image-meta.ts";
import { HttpError } from "../lib/http.ts";
import { all, first, run, batch, newId, nowIso } from "../lib/d1.ts";
import { assetKey, putBytes, deletePrefix } from "../lib/r2.ts";
import { fileUrlFor } from "../lib/files.ts";
import type { WorkerContext } from "../context.ts";

interface RefRow {
  id: string; task_id: string; ord: number; filename: string; mime: string; bytes: number; rel_path: string;
  media: string; role: string;
}

const toJson = (r: RefRow): RefJson => ({
  id: r.id, order: r.ord, filename: r.filename, mime: r.mime, bytes: r.bytes,
  url: fileUrlFor(r.rel_path), media: (r.media as VideoMedia) || "image", role: (r.role as RefRole) || "ref",
});

const rowsFor = (ctx: WorkerContext, tid: string): Promise<RefRow[]> =>
  all<RefRow>(ctx.db, "SELECT * FROM refs WHERE task_id = ? ORDER BY ord ASC", tid);

export async function listRefs(ctx: WorkerContext, tid: string): Promise<RefJson[]> {
  return (await rowsFor(ctx, tid)).map(toJson);
}

/** True when the bytes look like the claimed image format (TIFF has no parser in image-meta). */
function imageMagicMatches(bytes: Uint8Array, ext: string): boolean {
  if (ext === "tif" || ext === "tiff") {
    return bytes.length > 4 && ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[3] === 0x2a));
  }
  const info = readImageInfo(bytes);
  if (!info) return false;
  return info.format === (ext === "jpg" ? "jpeg" : ext);
}

function assertRoomForRef(kind: TaskKind, existing: RefRow[], incomingBytes: number): void {
  const [maxRefs, maxTotal, noun] = kind === "video"
    ? [MAX_VIDEO_TASK_REFS, MAX_VIDEO_TASK_TOTAL_BYTES, "references"]
    : [MAX_IMAGE_TASK_REFS, MAX_IMAGE_TASK_TOTAL_BYTES, "reference images"];
  if (existing.length >= maxRefs) throw new HttpError(400, `A task can have at most ${maxRefs} ${noun}`);
  if (existing.reduce((sum, r) => sum + r.bytes, 0) + incomingBytes > maxTotal) {
    throw new HttpError(413, `Reference files of a task are limited to ${maxTotal / 1024 / 1024}MB in total`);
  }
}

/** No sharp on Workers: oversized images are refused with an actionable message instead of resized. */
function assertSendableImage(bytes: Uint8Array): void {
  const info = readImageInfo(bytes);
  const tooBig = bytes.byteLength > SEND_MAX_BYTES;
  const tooLarge = !!info && (info.width > SEND_MAX_SIDE || info.height > SEND_MAX_SIDE
    || Math.max(info.width, info.height) > SEND_MAX_ASPECT * Math.min(info.width, info.height));
  if (tooBig || tooLarge) {
    throw new HttpError(400, "Image exceeds Model Studio input limits (7 MB, 8000 px per side, 10:1 aspect). Resize it before uploading: this deployment does not resize server-side.");
  }
}

export interface AddRefOptions { kind: TaskKind; role: RefRole }

/** Stores one uploaded reference; frame roles replace the previous file for that role. */
export async function addRef(ctx: WorkerContext, pid: string, tid: string, file: File, opts: AddRefOptions): Promise<RefJson> {
  const upload = classifyUpload(opts.kind, file.name, opts.role);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const cap = upload.media === "image" ? MAX_IMAGE_UPLOAD_BYTES : upload.media === "video" ? MAX_VIDEO_UPLOAD_BYTES : MAX_AUDIO_UPLOAD_BYTES;
  if (bytes.byteLength > cap) throw new HttpError(413, `Reference ${upload.media} exceeds ${cap / 1024 / 1024}MB`);
  if (upload.media === "image") {
    if (!imageMagicMatches(bytes, upload.ext)) throw new HttpError(400, `File content is not a valid ${upload.ext.toUpperCase()} image`);
    assertSendableImage(bytes);
  } else if (!avMagicMatches(bytes, upload.ext)) {
    throw new HttpError(400, `File content is not a valid ${upload.ext.toUpperCase()} ${upload.media} file`);
  }
  if (!(await first(ctx.db, "SELECT 1 FROM tasks WHERE id = ?", tid))) throw new HttpError(404, "Task not found");
  const rows = await rowsFor(ctx, tid);
  assertRoomForRef(opts.kind, rows, bytes.byteLength);
  const replaced = opts.role === "ref" ? [] : rows.filter((r) => r.role === opts.role);
  const kept = rows.filter((r) => !replaced.some((x) => x.id === r.id));
  const id = newId("r");
  const rel = `projects/${pid}/tasks/${tid}/refs/${id}.${upload.ext}`;
  await putBytes(ctx.media, assetKey(rel), bytes, MIME_BY_EXT[upload.ext]);
  const stmts = [
    ...replaced.map((r) => ctx.db.prepare("DELETE FROM refs WHERE id = ?").bind(r.id)),
    ...kept.map((r, i) => ctx.db.prepare("UPDATE refs SET ord = ? WHERE id = ?").bind(i + 1, r.id)),
    ctx.db.prepare("INSERT INTO refs (id, task_id, ord, filename, mime, bytes, rel_path, created_at, media, role) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, tid, kept.length + 1, file.name, MIME_BY_EXT[upload.ext]!, bytes.byteLength, rel, nowIso(), upload.media, opts.role),
  ];
  try {
    await batch(ctx.db, stmts);
  } catch (err) {
    await ctx.media.delete(assetKey(rel));
    throw err;
  }
  await Promise.all(replaced.map((r) => ctx.media.delete(assetKey(r.rel_path))));
  const row = await first<RefRow>(ctx.db, "SELECT * FROM refs WHERE id = ?", id);
  return toJson(row!);
}

/** `ids` must be an exact permutation of the task's ref ids. */
export async function reorderRefs(ctx: WorkerContext, tid: string, ids: unknown): Promise<void> {
  const current = (await rowsFor(ctx, tid)).map((r) => r.id);
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) throw new HttpError(400, "'ids' must be an array of ref ids");
  const sameSet = ids.length === current.length && new Set(ids).size === ids.length && ids.every((x) => current.includes(x as string));
  if (!sameSet) throw new HttpError(400, "'ids' must list every ref of the task exactly once");
  await batch(ctx.db, (ids as string[]).map((id, i) => ctx.db.prepare("UPDATE refs SET ord = ? WHERE id = ?").bind(i + 1, id)));
}

export async function deleteRef(ctx: WorkerContext, tid: string, refId: string): Promise<void> {
  const row = await first<RefRow>(ctx.db, "SELECT * FROM refs WHERE id = ? AND task_id = ?", refId, tid);
  if (!row) throw new HttpError(404, "Reference image not found");
  const remaining = (await rowsFor(ctx, tid)).filter((r) => r.id !== refId);
  await batch(ctx.db, [
    ctx.db.prepare("DELETE FROM refs WHERE id = ?").bind(refId),
    ...remaining.map((r, i) => ctx.db.prepare("UPDATE refs SET ord = ? WHERE id = ?").bind(i + 1, r.id)),
  ]);
  await ctx.media.delete(assetKey(row.rel_path));
}

/** Reads a stored ref's bytes (bounded: image refs are capped at upload). 409 when gone. */
export async function refBytes(ctx: WorkerContext, refId: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const row = await first<RefRow>(ctx.db, "SELECT * FROM refs WHERE id = ?", refId);
  if (!row) throw new HttpError(409, `Reference ${refId} no longer exists`);
  const obj = await ctx.media.get(assetKey(row.rel_path));
  if (!obj) throw new HttpError(409, `Reference file for ${row.filename} expired or is missing`);
  return { bytes: new Uint8Array(await obj.arrayBuffer()), mime: row.mime };
}

/** Base64 data URI for the upstream `content` array (Wan image references). */
export async function refDataUri(ctx: WorkerContext, refId: string): Promise<string> {
  const { bytes, mime } = await refBytes(ctx, refId);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return `data:${mime};base64,${btoa(binary)}`;
}

/** Removes every file of a task/run prefix (used by run cleanup helpers). */
export const deleteRefPrefix = (ctx: WorkerContext, prefix: string): Promise<number> => deletePrefix(ctx.media, assetKey(prefix));
