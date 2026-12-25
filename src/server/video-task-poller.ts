/**
 * Polls submitted Model Studio video tasks (`GET /api/v1/tasks/{id}`) every `ctx.videoPolling.intervalMs`
 * until SUCCEEDED (video downloaded to `runs/<runId>/<modelKey>-0.mp4|mov`, plus `<modelKey>-last.<ext>` when the
 * last frame was requested) or FAILED / CANCELED / UNKNOWN.
 * Transient failures (network, 429, 5xx, missing key, unreadable credentials, and 401/403 because a
 * rotated or mistyped key can be fixed in settings while the task keeps running upstream) are retried
 * for up to 30 minutes; a task older than 24 hours (upstream task ids expire then) fails with a timeout.
 * Results are keyed `${runId}/${modelKey}`; every terminal outcome releases the family slot and closes
 * the run once nothing is left unfinished. Polling resumes on startup; app stop clears the timers.
 */
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppContext } from "./app-context.ts";
import { originOf } from "./http-utils.ts";
import { loadAuth, resolveEffective } from "./model-studio-auth-store.ts";
import { fileUrl, runDir } from "./paths.ts";
import { findRunResult, markRunDoneIfFinished, runExists, saveResult, type ModelResult, type RunInputs, type ResumableVideoResult } from "./run-store.ts";
import { downloadImageFile, downloadToFile } from "./translation-file-download.ts";
import { getVideoCatalog } from "./video-catalog-store.ts";
import { estimateVideoCost, outputSeconds, requestedSecondsFor } from "./video-cost-estimate.ts";
import { concurrencyGroupOf, holdSlot, releaseSlot } from "./video-family-gate.ts";
import { looksLikeVideoContainer, resultFileExt } from "./video-output-format.ts";
import { queryVideoTask, taskOutput, type TaskOutput } from "./video-task-client.ts";

export const DEFAULT_VIDEO_POLL_INTERVAL_MS = 15_000;
export const VIDEO_POLL_GIVE_UP_MS = 30 * 60_000;
export const MAX_VIDEO_TASK_AGE_MS = 24 * 60 * 60_000;
export const VIDEO_DOWNLOAD_LIMIT = 500 * 1024 * 1024;
export const VIDEO_DOWNLOAD_TIMEOUT_MS = 300_000;

export const resultKey = (runId: string, modelKey: string) => `${runId}/${modelKey}`;

/** Poll HTTP statuses fixable in settings (expired / rotated / wrong-account key): retried, not terminal. */
export const RETRYABLE_POLL_STATUSES = [401, 403];

/** Runs `work` in the background (awaited by app stop and tests); an unexpected throw fails the result. */
export function trackVideoWork(ctx: AppContext, runId: string, modelKey: string, work: () => Promise<void>): void {
  const done: Promise<void> = work()
    .catch((err) => {
      const message = (err as Error)?.message ?? String(err);
      console.error(`video ${resultKey(runId, modelKey)}: ${message}`);
      try {
        const found = findRunResult(ctx, runId, modelKey);
        if (found) finishResult(ctx, runId, { ...found.result, status: "error", error: `Failed to process the video task: ${message}` });
        else releaseSlot(ctx, resultKey(runId, modelKey));
      } catch {
        // The DB may already be closed during shutdown; the result is recovered on next start.
      }
    })
    .finally(() => ctx.pendingRuns.delete(done));
  ctx.pendingRuns.add(done);
}

/** Saves a terminal result, frees its slot and closes the run when everything finished. */
export function finishResult(ctx: AppContext, runId: string, result: ModelResult): void {
  const key = resultKey(runId, result.modelKey);
  ctx.videoPolling.failingSince.delete(key);
  saveResult(ctx, runId, result);
  releaseSlot(ctx, key);
  markRunDoneIfFinished(ctx, runId);
}

export function scheduleVideoTaskPoll(ctx: AppContext, runId: string, modelKey: string, delayMs = ctx.videoPolling.intervalMs): void {
  const polling = ctx.videoPolling;
  if (polling.stopped) return;
  const key = resultKey(runId, modelKey);
  clearTimeout(polling.timers.get(key));
  const timer = setTimeout(() => {
    polling.timers.delete(key);
    if (!polling.stopped) trackVideoWork(ctx, runId, modelKey, () => pollVideoTask(ctx, runId, modelKey));
  }, delayMs);
  polling.timers.set(key, timer);
}

function retryOrFail(ctx: AppContext, runId: string, result: ModelResult, message: string): void {
  const failing = ctx.videoPolling.failingSince;
  const key = resultKey(runId, result.modelKey);
  const since = failing.get(key) ?? Date.now();
  failing.set(key, since);
  if (Date.now() - since < VIDEO_POLL_GIVE_UP_MS) return scheduleVideoTaskPoll(ctx, runId, result.modelKey);
  finishResult(ctx, runId, { ...result, status: "error", error: `Gave up polling after 30 minutes of failures: ${message}` });
}

/** Upstream submit_time -> end_time when both parse (same clock), else wall time since submit. */
function latencyFrom(result: ModelResult, out: TaskOutput): number | undefined {
  const parse = (t?: string) => (t ? Date.parse(t.replace(" ", "T")) : NaN);
  const upstream = parse(out.endTime) - parse(out.submitTime);
  if (Number.isFinite(upstream) && upstream >= 0) return Math.round(upstream);
  const submitted = result.submittedAt ? Date.parse(result.submittedAt) : NaN;
  return Number.isFinite(submitted) ? Date.now() - submitted : undefined;
}

/** The last frame is a bonus: a failed download is logged and the video result still succeeds. */
async function downloadLastFrame(ctx: AppContext, url: string, dir: string, modelKey: string): Promise<string | undefined> {
  try {
    return fileUrl(ctx.imagesDir, await downloadImageFile(url, dir, `${modelKey}-last`));
  } catch (err) {
    console.warn(`[video] last frame of ${modelKey} not downloaded: ${(err as Error).message}`);
    return undefined;
  }
}

async function completeVideo(ctx: AppContext, runId: string, found: { result: ModelResult; inputs: RunInputs; taskId: string; projectId: string }, out: TaskOutput, usage: unknown): Promise<void> {
  const base: ModelResult = { ...found.result, taskStatus: out.status, usage, latencyMs: latencyFrom(found.result, out) };
  if (!out.videoUrl) return finishResult(ctx, runId, { ...base, status: "error", error: "Task succeeded but returned no video_url" });
  // The task/project may have been deleted meanwhile; do not recreate its folder.
  if (!runExists(ctx, runId)) return releaseSlot(ctx, resultKey(runId, base.modelKey));
  const params = found.inputs.videoParams;
  const catalog = getVideoCatalog(ctx.db).models;
  const model = catalog.find((m) => m.key === base.modelKey);
  const ext = resultFileExt(found.result.payload as { parameters?: Record<string, unknown> } | null, params, model);
  const dir = runDir(ctx.imagesDir, found.projectId, found.taskId, runId);
  const dest = join(dir, `${base.modelKey}-0.${ext}`);
  const dlStart = performance.now();
  let bytes: number;
  try {
    ({ bytes } = await downloadToFile(out.videoUrl, dest, VIDEO_DOWNLOAD_LIMIT, VIDEO_DOWNLOAD_TIMEOUT_MS, ctx.videoPolling.abort.signal));
    const head = new Uint8Array(await Bun.file(dest).slice(0, 12).arrayBuffer());
    if (!looksLikeVideoContainer(head, ext)) throw new Error(`Downloaded file is not an ${ext.toUpperCase()} video`);
  } catch (err) {
    rmSync(dest, { force: true });
    // Aborted by app stop: the task keeps its id and the next start polls and downloads it again.
    if (ctx.videoPolling.stopped) return;
    return finishResult(ctx, runId, { ...base, status: "error", error: `Generated but could not download the video: ${(err as Error).message}` });
  }
  if (!runExists(ctx, runId)) {
    // Deleted during the download, which re-created the run folder: remove it entirely.
    rmSync(dirname(dest), { recursive: true, force: true });
    return releaseSlot(ctx, resultKey(runId, base.modelKey));
  }
  const lastFrameUrl = out.lastFrameUrl ? await downloadLastFrame(ctx, out.lastFrameUrl, dir, base.modelKey) : undefined;
  const requested = requestedSecondsFor(params, base.mode);
  const durationSec = outputSeconds(usage, model?.family) ?? requested;
  const estCost = model && params
    ? estimateVideoCost({ model, catalog, resolution: params.resolution, audio: params.audio, requestedSeconds: requested ?? 0, usage })
    : undefined;
  finishResult(ctx, runId, {
    ...base, status: "ok", downloadMs: Math.round(performance.now() - dlStart),
    videos: [{
      url: fileUrl(ctx.imagesDir, dest), bytes, ...(durationSec !== undefined ? { durationSec } : {}), origin: originOf(out.videoUrl),
      ...(lastFrameUrl ? { lastFrameUrl } : {}),
      ...(found.inputs.slow ? { restore: { factor: found.inputs.slow.factor } } : {}),
    }],
    ...(estCost !== undefined ? { estCost } : {}),
  });
}

export async function pollVideoTask(ctx: AppContext, runId: string, modelKey: string): Promise<void> {
  const found = findRunResult(ctx, runId, modelKey);
  const { result } = found ?? {};
  if (!found || !result || result.status !== "running" || !result.upstreamTaskId) return releaseSlot(ctx, resultKey(runId, modelKey));
  const submitted = result.submittedAt ? Date.parse(result.submittedAt) : NaN;
  if (Number.isFinite(submitted) && Date.now() - submitted > MAX_VIDEO_TASK_AGE_MS) {
    return finishResult(ctx, runId, { ...result, status: "error", error: "Timeout: the video task did not finish within 24 hours" });
  }
  let auth: ReturnType<typeof resolveEffective>;
  try {
    auth = resolveEffective(loadAuth(ctx.imagesDir), found.projectId);
  } catch (err) {
    // A corrupt credentials file can be fixed in settings, so it must not permanently fail the task.
    return retryOrFail(ctx, runId, result, (err as Error).message);
  }
  if (!auth?.apiKey) return retryOrFail(ctx, runId, result, "No API key configured");
  const outcome = await queryVideoTask(auth.endpoint, auth.apiKey, result.upstreamTaskId);
  const current = findRunResult(ctx, runId, modelKey);
  if (!current || current.result.status !== "running") return releaseSlot(ctx, resultKey(runId, modelKey));
  if (!outcome.ok) {
    if (outcome.transient || RETRYABLE_POLL_STATUSES.includes(outcome.httpStatus ?? 0)) return retryOrFail(ctx, runId, current.result, outcome.error ?? "Request failed");
    return finishResult(ctx, runId, { ...current.result, status: "error", error: outcome.error ?? "Task query failed" });
  }
  ctx.videoPolling.failingSince.delete(resultKey(runId, modelKey));
  const out = taskOutput(outcome.data);
  if (out.status === "SUCCEEDED") return completeVideo(ctx, runId, current, out, outcome.data?.usage);
  if (["FAILED", "CANCELED", "UNKNOWN"].includes(out.status)) {
    const reason = out.code || out.message ? `${out.code ?? out.status}: ${out.message ?? "no message"}` : `Task ${out.status.toLowerCase()}`;
    return finishResult(ctx, runId, { ...current.result, status: "error", taskStatus: out.status, error: reason, usage: outcome.data?.usage });
  }
  if (out.status && out.status !== current.result.taskStatus) saveResult(ctx, runId, { ...current.result, taskStatus: out.status });
  scheduleVideoTaskPoll(ctx, runId, modelKey);
}

/** Startup: results already submitted upstream take their family slot again and resume polling. */
export function resumeVideoPolling(ctx: AppContext, resumable: ResumableVideoResult[]): void {
  const models = getVideoCatalog(ctx.db).models;
  for (const { runId, modelKey } of resumable) {
    const model = models.find((m) => m.key === modelKey);
    holdSlot(ctx, model ? concurrencyGroupOf(model) : "wan", resultKey(runId, modelKey));
    scheduleVideoTaskPoll(ctx, runId, modelKey);
  }
}

/** App stop: no new polls or submissions; submitted tasks keep their id and resume on next start. */
export function stopVideoPolling(ctx: AppContext): void {
  const polling = ctx.videoPolling;
  polling.stopped = true;
  polling.abort.abort(new Error("Server is stopping"));
  for (const timer of polling.timers.values()) clearTimeout(timer);
  polling.timers.clear();
  polling.waiting.clear();
}
