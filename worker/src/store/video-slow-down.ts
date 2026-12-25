/**
 * Uploads of the slow-down flow: the slowed reference a run will send to the model, and the
 * speed-restored result. Both are retimed by the browser and streamed straight into R2; the
 * Worker only checks the container's magic bytes and records the state of the result.
 */
import type { RunJson } from "../../../src/server/run-store.ts";
import { WORKER_MAX_VIDEO_UPLOAD_BYTES } from "../../../src/server/ref-media-validation.ts";
import { extOf, restoredSeconds, slowInputTarget, videoAwaitingRestore, withRestoredVideo } from "../../../src/server/video-slow-down.ts";
import type { WorkerContext } from "../context.ts";
import { newId } from "../lib/d1.ts";
import { fileUrlFor } from "../lib/files.ts";
import { HttpError } from "../lib/http.ts";
import { assetKey } from "../lib/r2.ts";
import { runPrefix, slowInputRel } from "../runs/snapshot.ts";
import { getTask } from "./projects.ts";
import { putSniffed } from "./refs-stream-upload.ts";
import { commitRestoredVideo, findRunResult, getRun } from "./runs.ts";

/** The raw body and its declared length; R2 needs the length up front to stream the upload. */
function videoBody(req: Request): { body: ReadableStream<Uint8Array>; length: number } {
  if (!req.body) throw new HttpError(400, "Missing upload body");
  const length = Number(req.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0) throw new HttpError(411, "A content-length is required for raw uploads");
  if (length > WORKER_MAX_VIDEO_UPLOAD_BYTES) throw new HttpError(413, `Video exceeds ${WORKER_MAX_VIDEO_UPLOAD_BYTES / 1024 / 1024}MB`);
  return { body: req.body, length };
}

/** Stores the slowed copy of a reference. Runs copy it, so a later upload may replace it. */
export async function saveSlowInput(ctx: WorkerContext, tid: string, req: Request): Promise<{ refId: string; factor: number; bytes: number }> {
  const task = await getTask(ctx, tid);
  const { ref, factor, ext } = slowInputTarget(task.refs, new URL(req.url).searchParams);
  const { body, length } = videoBody(req);
  await putSniffed(ctx, slowInputRel(task, { ref, factor }), body, ext, "video", length);
  return { refId: ref.id, factor, bytes: length };
}

/** Stores the speed-restored video of a result and makes it the result's video. Repeating it changes nothing. */
export async function saveRestoredVideo(ctx: WorkerContext, runId: string, modelKey: string, req: Request): Promise<RunJson> {
  const found = await findRunResult(ctx, runId, modelKey);
  if (!found) throw new HttpError(404, "Result not found");
  const raw = videoAwaitingRestore(found.result);
  if (!raw) {
    await req.body?.cancel().catch(() => undefined);
    return getRun(ctx, runId);
  }
  const durationSec = restoredSeconds(new URL(req.url).searchParams);
  const { body, length } = videoBody(req);
  const ext = extOf(raw.url);
  // A key of its own per upload: an upload that loses the race must not touch the winner's file.
  const rel = `${runPrefix(found.projectId, found.taskId, runId)}${modelKey}-0-final-${newId("v")}.${ext}`;
  await putSniffed(ctx, rel, body, ext, "video", length);
  const committed = await commitRestoredVideo(ctx, runId, withRestoredVideo(found.result, { url: fileUrlFor(rel), bytes: length, durationSec }));
  if (!committed) await ctx.media.delete(assetKey(rel));
  return getRun(ctx, runId);
}
