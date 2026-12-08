/**
 * Ordered references of a task. Order is 1-based and contiguous (#1..#N) over all refs.
 * Image tasks hold images only (the order of `{image}` items in the upstream `content` array).
 * Video tasks also hold video/audio refs plus at most one `first_frame` and one `last_frame` image;
 * uploading a frame replaces the existing one in that slot. Video/audio files are stored as-is.
 * Files live at projects/<pid>/tasks/<tid>/refs/<refId>.<ext>.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AppContext } from "./app-context.ts";
import { newId, nowIso } from "./db.ts";
import { HttpError } from "./http-utils.ts";
import { fileUrl, refsDir } from "./paths.ts";
import { readImageInfo } from "./image-meta.ts";
import { fitReferenceImage, type ImageSummary } from "./ref-image-fitting.ts";
import {
  avMagicMatches, classifyUpload, MAX_IMAGE_TASK_REFS, MAX_IMAGE_TASK_TOTAL_BYTES, MAX_IMAGE_UPLOAD_BYTES,
  MAX_VIDEO_TASK_REFS, MAX_VIDEO_TASK_TOTAL_BYTES, MIME_BY_EXT, type TaskKind,
} from "./ref-media-validation.ts";
import type { VideoMedia } from "./video-catalog-store.ts";
import type { RefRole } from "./video-mode-detection.ts";

/** Largest image accepted on upload (kept for callers that predate video refs). */
export const MAX_UPLOAD_BYTES = MAX_IMAGE_UPLOAD_BYTES;

export interface RefJson {
  id: string;
  order: number;
  filename: string;
  mime: string;
  bytes: number;
  url: string;
  media: VideoMedia;
  role: RefRole;
}

interface RefRow {
  id: string; task_id: string; ord: number; filename: string; mime: string; bytes: number; rel_path: string;
  media: string; role: string;
}

function rowsFor(ctx: AppContext, tid: string): RefRow[] {
  return ctx.db.query<RefRow, [string]>("SELECT * FROM refs WHERE task_id = ? ORDER BY ord ASC").all(tid);
}

function toJson(ctx: AppContext, r: RefRow): RefJson {
  return {
    id: r.id, order: r.ord, filename: r.filename, mime: r.mime, bytes: r.bytes,
    url: fileUrl(ctx.imagesDir, resolve(ctx.imagesDir, r.rel_path)),
    media: (r.media as VideoMedia) || "image", role: (r.role as RefRole) || "ref",
  };
}

export function listRefs(ctx: AppContext, _pid: string, tid: string): RefJson[] {
  return rowsFor(ctx, tid).map((r) => toJson(ctx, r));
}

/** True when the bytes look like the claimed image format (TIFF has no parser in image-meta). */
function imageMagicMatches(bytes: Uint8Array, ext: string): boolean {
  if (ext === "tif" || ext === "tiff") {
    return bytes.length > 4 && ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[3] === 0x2a));
  }
  const info = readImageInfo(bytes);
  if (!info) return false;
  const expected = ext === "jpg" ? "jpeg" : ext;
  return info.format === expected;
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

/** Set when an upload had to be scaled down / re-encoded to satisfy Model Studio's input limits. */
export interface RefResizeNote {
  from: ImageSummary;
  to: ImageSummary;
}

export type AddedRef = RefJson & { resized?: RefResizeNote };

export interface AddRefOptions {
  kind: TaskKind;
  role: RefRole;
}

export async function addRef(ctx: AppContext, pid: string, tid: string, file: File, opts: AddRefOptions = { kind: "image", role: "ref" }): Promise<AddedRef> {
  let filename = (file.name || "image").slice(0, 200);
  const upload = classifyUpload(opts.kind, filename, opts.role);
  let ext = upload.ext;
  const label = upload.media === "image" ? "Reference image" : `Reference ${upload.media}`;
  if (file.size === 0) throw new HttpError(400, "File is empty");
  if (file.size > upload.maxBytes) throw new HttpError(413, `${label} exceeds ${upload.maxBytes / 1024 / 1024}MB`);
  // A replaced frame slot frees its place, so it is not counted against the caps.
  const others = (rows: RefRow[]) => (upload.role === "ref" ? rows : rows.filter((r) => r.role !== upload.role));
  assertRoomForRef(opts.kind, others(rowsFor(ctx, tid)), 0);
  const original = new Uint8Array(await file.arrayBuffer());

  let bytes: Uint8Array = original;
  let resized: RefResizeNote | undefined;
  if (upload.media === "image") {
    if (!imageMagicMatches(original, ext)) throw new HttpError(400, `File content is not a valid ${ext.toUpperCase()} image`);
    // Oversized or over-dimensioned images are scaled down here, so what is stored (and later sent) always fits.
    const fitted = await fitReferenceImage(original, ext, MIME_BY_EXT[ext]);
    bytes = fitted.bytes;
    if (fitted.resized) {
      ext = fitted.ext;
      filename = `${filename.replace(/\.[^./\\]+$/, "")}.${ext}`;
      resized = { from: fitted.from, to: fitted.to };
    }
  } else if (!avMagicMatches(original, ext)) {
    throw new HttpError(400, `File content is not a valid ${ext.toUpperCase()} ${upload.media} file`);
  }

  // Everything below is synchronous: the caps are re-checked against the current rows and the
  // file + row are written with no await in between, so parallel uploads and a task delete
  // during the read above cannot overshoot the caps or leave a stray file.
  if (!ctx.db.query("SELECT 1 FROM tasks WHERE id = ?").get(tid)) throw new HttpError(404, "Task not found");
  assertRoomForRef(opts.kind, others(rowsFor(ctx, tid)), bytes.byteLength);
  const replaced = upload.role === "ref" ? [] : rowsFor(ctx, tid).filter((r) => r.role === upload.role);
  const id = newId("r");
  const dir = refsDir(ctx.imagesDir, pid, tid);
  mkdirSync(dir, { recursive: true });
  const abs = join(dir, `${id}.${ext}`);
  writeFileSync(abs, bytes);
  const rel = abs.slice(resolve(ctx.imagesDir).length + 1);
  try {
    ctx.db.transaction(() => {
      for (const old of replaced) ctx.db.query("DELETE FROM refs WHERE id = ?").run(old.id);
      renumber(ctx, tid);
      const nextOrd = (ctx.db.query<{ m: number | null }, [string]>("SELECT MAX(ord) AS m FROM refs WHERE task_id = ?").get(tid)?.m ?? 0) + 1;
      ctx.db
        .query("INSERT INTO refs (id, task_id, ord, filename, mime, bytes, rel_path, created_at, media, role) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, tid, nextOrd, filename, MIME_BY_EXT[ext], bytes.byteLength, rel, nowIso(), upload.media, upload.role);
    })();
  } catch (err) {
    rmSync(abs, { force: true });
    throw err;
  }
  for (const old of replaced) rmSync(resolve(ctx.imagesDir, old.rel_path), { force: true });
  const json = toJson(ctx, ctx.db.query<RefRow, [string]>("SELECT * FROM refs WHERE id = ?").get(id)!);
  return resized ? { ...json, resized } : json;
}

/** Renumbers a task's refs #1..#N keeping their relative order. */
function renumber(ctx: AppContext, tid: string): void {
  const update = ctx.db.query("UPDATE refs SET ord = ? WHERE id = ?");
  rowsFor(ctx, tid).forEach((r, i) => update.run(i + 1, r.id));
}

/** `ids` must be an exact permutation of the task's ref ids. */
export function reorderRefs(ctx: AppContext, tid: string, ids: unknown): void {
  const current = rowsFor(ctx, tid).map((r) => r.id);
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) throw new HttpError(400, "'ids' must be an array of ref ids");
  const sameSet = ids.length === current.length && new Set(ids).size === ids.length && ids.every((x) => current.includes(x as string));
  if (!sameSet) throw new HttpError(400, "'ids' must list every ref of the task exactly once");
  const update = ctx.db.query("UPDATE refs SET ord = ? WHERE id = ?");
  ctx.db.transaction(() => (ids as string[]).forEach((id, i) => update.run(i + 1, id)))();
}

export function deleteRef(ctx: AppContext, tid: string, refId: string): void {
  const row = ctx.db.query<RefRow, [string, string]>("SELECT * FROM refs WHERE id = ? AND task_id = ?").get(refId, tid);
  if (!row) throw new HttpError(404, "Reference image not found");
  ctx.db.query("DELETE FROM refs WHERE id = ?").run(refId);
  rmSync(resolve(ctx.imagesDir, row.rel_path), { force: true });
  // Renumber remaining refs so numbering stays #1..#N.
  ctx.db.transaction(() => renumber(ctx, tid))();
}

/** Reads a ref file's bytes and MIME type; 409 when the ref or its file disappeared. */
/** Absolute path and MIME type of a stored ref file; 409 when the ref row is gone. */
export function refFileSource(ctx: AppContext, ref: Pick<RefJson, "id">): { path: string; mime: string } {
  const row = ctx.db.query<RefRow, [string]>("SELECT * FROM refs WHERE id = ?").get(ref.id);
  if (!row) throw new HttpError(409, `Reference ${ref.id} no longer exists`);
  return { path: resolve(ctx.imagesDir, row.rel_path), mime: row.mime };
}

export function readRefFile(ctx: AppContext, ref: Pick<RefJson, "id" | "order" | "filename">): { bytes: Buffer; mime: string } {
  const { path, mime } = refFileSource(ctx, ref);
  try {
    return { bytes: readFileSync(path), mime };
  } catch {
    throw new HttpError(409, `Reference file for #${ref.order} (${ref.filename}) is missing on disk`);
  }
}

/** Reads a ref file as a base64 data URI for the upstream `content` array. */
export function refDataUri(ctx: AppContext, ref: RefJson): string {
  const { bytes, mime } = readRefFile(ctx, ref);
  return `data:${mime};base64,${bytes.toString("base64")}`;
}
