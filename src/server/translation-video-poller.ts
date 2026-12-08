/**
 * Video translation lifecycle: submit VideoTranslation (returns a TaskId), then poll
 * QueryAsyncTaskResult every `ctx.translationPolling.intervalMs` until COMPLETED or FAILED.
 * Transient poll failures (network, 429, 5xx, unreadable key file) are retried for up to 30 minutes; other failures end the job.
 * A job still unfinished MAX_VIDEO_JOB_AGE_MS after creation fails with code "Timeout" instead of polling forever.
 * Running jobs are resumed on startup (video with a TaskId) or marked interrupted; app stop clears timers.
 * Note: `Success` can be true while `Status` is FAILED, so the status is always checked.
 */
import type { AppContext } from "./app-context.ts";
import { resolveAidgeConnection } from "./aidge-auth-store.ts";
import { describeFailure, isTransientFailure, sendAidgeRequest } from "./aidge-client.ts";
import { buildAidgeRequest, type BuiltAidgeRequest } from "./aidge-request-builder.ts";
import { failTranslationJob, trackBackground } from "./translation-background-task.ts";
import { publicUrlHint } from "./translation-input-validation.ts";
import { findTranslationJob, runningTranslationJobs, updateTranslationJob, type TranslationError } from "./translation-job-store.ts";
import { completeVideoJob, failVideoJob } from "./translation-video-result.ts";

export const DEFAULT_POLL_INTERVAL_MS = 10_000;
export const POLL_GIVE_UP_MS = 30 * 60_000;
/** Inputs are at most a few minutes long, so a task still not finished after this is treated as lost upstream. */
export const MAX_VIDEO_JOB_AGE_MS = 6 * 60 * 60_000;
const SUBMIT_TIMEOUT_MS = 60_000;
const QUERY_TIMEOUT_MS = 30_000;
export const NO_KEY_MESSAGE = "Aidge API key is not configured. Add it in Global settings.";

export async function submitVideoJob(ctx: AppContext, jobId: string, built: BuiltAidgeRequest, videoUrl: string): Promise<void> {
  const outcome = await sendAidgeRequest(built, SUBMIT_TIMEOUT_MS);
  if (!findTranslationJob(ctx, jobId)) return;
  if (!outcome.ok) {
    failTranslationJob(ctx, jobId, { code: outcome.code ?? "RequestFailed", message: describeFailure(outcome) + publicUrlHint(videoUrl) }, outcome.requestId);
    return;
  }
  const taskId = outcome.data?.TaskId;
  if (typeof taskId !== "string" || !taskId) {
    failTranslationJob(ctx, jobId, { code: "NoTaskId", message: "Aidge accepted the request but returned no TaskId" }, outcome.requestId);
    return;
  }
  updateTranslationJob(ctx, jobId, { upstreamTaskId: taskId, requestId: outcome.requestId });
  scheduleVideoPoll(ctx, jobId);
}

export function scheduleVideoPoll(ctx: AppContext, jobId: string, delayMs = ctx.translationPolling.intervalMs): void {
  const polling = ctx.translationPolling;
  if (polling.stopped) return;
  clearTimeout(polling.timers.get(jobId));
  const timer = setTimeout(() => {
    polling.timers.delete(jobId);
    if (!polling.stopped) trackBackground(ctx, jobId, () => pollVideoJob(ctx, jobId));
  }, delayMs);
  polling.timers.set(jobId, timer);
}

/** Retries a transient failure until it has lasted POLL_GIVE_UP_MS, then fails the job. */
function retryOrFail(ctx: AppContext, jobId: string, error: TranslationError): void {
  const failing = ctx.translationPolling.failingSince;
  const since = failing.get(jobId) ?? Date.now();
  failing.set(jobId, since);
  if (Date.now() - since < POLL_GIVE_UP_MS) {
    scheduleVideoPoll(ctx, jobId);
    return;
  }
  failing.delete(jobId);
  failTranslationJob(ctx, jobId, { code: error.code, message: `Gave up polling after 30 minutes of failures: ${error.message}` });
}

export async function pollVideoJob(ctx: AppContext, jobId: string): Promise<void> {
  const job = findTranslationJob(ctx, jobId);
  if (!job || job.status !== "running" || !job.upstreamTaskId) return;
  if (Date.now() - Date.parse(job.createdAt) > MAX_VIDEO_JOB_AGE_MS) {
    ctx.translationPolling.failingSince.delete(jobId);
    failTranslationJob(ctx, jobId, { code: "Timeout", message: "Aidge did not finish the task within 6 hours; it was probably lost upstream" });
    return;
  }
  let conn: ReturnType<typeof resolveAidgeConnection>;
  try {
    conn = resolveAidgeConnection(ctx.imagesDir);
  } catch (err) {
    // A corrupt key file can be fixed in settings, so it must not permanently fail running jobs.
    return retryOrFail(ctx, jobId, { code: "AuthFileUnreadable", message: (err as Error).message });
  }
  // The key may be re-added in settings, so a missing key is retried like a transient failure.
  if (!conn.apiKey) return retryOrFail(ctx, jobId, { code: "NoApiKey", message: NO_KEY_MESSAGE });
  const outcome = await sendAidgeRequest(buildAidgeRequest(conn, "QueryAsyncTaskResult", { TaskId: job.upstreamTaskId }), QUERY_TIMEOUT_MS);
  if (!findTranslationJob(ctx, jobId)) return;
  if (!outcome.ok) {
    const error = { code: outcome.code ?? "RequestFailed", message: describeFailure(outcome) };
    if (isTransientFailure(outcome)) return retryOrFail(ctx, jobId, error);
    ctx.translationPolling.failingSince.delete(jobId);
    failTranslationJob(ctx, jobId, error, outcome.requestId);
    return;
  }
  ctx.translationPolling.failingSince.delete(jobId);
  const data = outcome.data ?? {};
  const status = typeof data.Status === "string" ? data.Status.toUpperCase() : "";
  if (status === "COMPLETED") await completeVideoJob(ctx, job, data);
  else if (status === "FAILED") failVideoJob(ctx, job, data);
  else scheduleVideoPoll(ctx, jobId);
}

/** Startup: resume polling video jobs that have a TaskId; anything else that was running cannot finish. */
export function recoverTranslationJobs(ctx: AppContext): void {
  for (const job of runningTranslationJobs(ctx)) {
    if (job.kind === "video" && job.upstreamTaskId) scheduleVideoPoll(ctx, job.id);
    else failTranslationJob(ctx, job.id, { code: "Interrupted", message: "Interrupted by server restart" });
  }
}

export function cancelVideoPoll(ctx: AppContext, jobId: string): void {
  clearTimeout(ctx.translationPolling.timers.get(jobId));
  ctx.translationPolling.timers.delete(jobId);
  ctx.translationPolling.failingSince.delete(jobId);
}

/** App stop: no new polls; running jobs keep their TaskId and resume on next start. */
export function stopTranslationPolling(ctx: AppContext): void {
  ctx.translationPolling.stopped = true;
  for (const timer of ctx.translationPolling.timers.values()) clearTimeout(timer);
  ctx.translationPolling.timers.clear();
}
