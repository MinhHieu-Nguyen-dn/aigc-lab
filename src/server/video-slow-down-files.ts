/**
 * Files of the slow-down flow on the Bun server: the slowed reference uploaded before a run
 * (`tasks/<tid>/slow/`) and the speed-restored result uploaded after it (next to the raw result).
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppContext } from "./app-context.ts";
import { HttpError } from "./http-utils.ts";
import { fileUrl, runDir, slowInputsDir } from "./paths.ts";
import { getTask, type TaskJson } from "./project-task-store.ts";
import { avMagicMatches, MAX_VIDEO_UPLOAD_BYTES } from "./ref-media-validation.ts";
import type { RefJson } from "./ref-store.ts";
import { findRunResult, getRun, saveResult, type RunJson } from "./run-store.ts";
import { extOf, missingSlowInput, restoredSeconds, slowInputName, slowInputTarget, videoAwaitingRestore, withRestoredVideo } from "./video-slow-down.ts";

function assertVideo(bytes: Uint8Array, ext: string): void {
  if (!bytes.byteLength) throw new HttpError(400, "Missing upload body");
  if (bytes.byteLength > MAX_VIDEO_UPLOAD_BYTES) throw new HttpError(413, `Video exceeds ${MAX_VIDEO_UPLOAD_BYTES / 1024 / 1024}MB`);
  if (!avMagicMatches(bytes, ext)) throw new HttpError(400, `File content is not a valid ${ext.toUpperCase()} video`);
}

/** Stores the slowed copy of a reference. A task keeps only its latest one. */
export async function saveSlowInput(ctx: AppContext, tid: string, req: Request): Promise<{ refId: string; factor: number; bytes: number }> {
  // The body is read before any check: an unread one would stall the browser's keep-alive connection.
  const bytes = new Uint8Array(await req.arrayBuffer());
  const task = getTask(ctx, tid);
  const { ref, factor, ext } = slowInputTarget(task.refs, new URL(req.url).searchParams);
  assertVideo(bytes, ext);
  const dir = slowInputsDir(ctx.imagesDir, task.projectId, task.id);
  // Runs hard-link this file, so it must be replaced by a new file and never overwritten in place.
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, slowInputName(ref, factor)), bytes);
  return { refId: ref.id, factor, bytes: bytes.byteLength };
}

/** Path of the slowed copy a run needs; 400 when it was not uploaded for this reference and factor. */
export function requireSlowInput(ctx: AppContext, task: TaskJson, ref: RefJson, factor: number): string {
  const path = join(slowInputsDir(ctx.imagesDir, task.projectId, task.id), slowInputName(ref, factor));
  if (!existsSync(path)) throw missingSlowInput(factor);
  return path;
}

/** Stores the speed-restored video of a result and makes it the result's video. Repeating it changes nothing. */
export async function saveRestoredVideo(ctx: AppContext, runId: string, modelKey: string, req: Request): Promise<RunJson> {
  const bytes = new Uint8Array(await req.arrayBuffer());
  // No await below, so two browser tabs restoring the same result cannot interleave.
  const found = findRunResult(ctx, runId, modelKey);
  if (!found) throw new HttpError(404, "Result not found");
  const raw = videoAwaitingRestore(found.result);
  if (raw) {
    const durationSec = restoredSeconds(new URL(req.url).searchParams);
    const ext = extOf(raw.url);
    assertVideo(bytes, ext);
    const dest = join(runDir(ctx.imagesDir, found.projectId, found.taskId, runId), `${modelKey}-0-final.${ext}`);
    writeFileSync(dest, bytes);
    saveResult(ctx, runId, withRestoredVideo(found.result, { url: fileUrl(ctx.imagesDir, dest), bytes: bytes.byteLength, durationSec }));
  }
  return getRun(ctx, runId);
}
