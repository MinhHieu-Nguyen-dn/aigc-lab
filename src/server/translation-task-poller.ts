/**
 * Lifecycle of an Aidge task, for image and video translation alike: submit (returns a TaskId), then
 * poll QueryAsyncTaskResult until COMPLETED or FAILED. Any other status (QUEUED, IN_PROGRESS, ...)
 * means unfinished. Images are polled at most 3s apart, video every `ctx.translationPolling.intervalMs`.
 * Transient poll failures (network, 429, 5xx, unreadable key file) are retried for up to 30 minutes; other failures end the job.
 * A job still unfinished past its kind's maximum age fails with code "Timeout" instead of polling forever.
 * Running jobs with a TaskId are resumed on startup, others marked interrupted; app stop clears timers.
 * Note: `Success` can be true while `Status` is FAILED, so the status is always checked.
 */
import type { AppContext } from "./app-context.ts";
import { resolveAidgeConnection } from "./aidge-auth-store.ts";
import { describeFailure, isTransientFailure, sendAidgeRequest } from "./aidge-client.ts";
import { buildAidgeRequest, type BuiltAidgeRequest } from "./aidge-request-builder.ts";
import { failTranslationJob, trackBackground } from "./translation-background-task.ts";
import { completeImageJob, failImageJob } from "./translation-image-result.ts";
import { publicUrlHint } from "./translation-input-validation.ts";
import { findTranslationJob, runningTranslationJobs, updateTranslationJob, type TranslationError } from "./translation-job-store.ts";
import { completeVideoJob, failVideoJob } from "./translation-video-result.ts";

export const DEFAULT_POLL_INTERVAL_MS = 10_000;
/** Images usually finish within seconds, so they are polled more often than video. */
export const IMAGE_POLL_INTERVAL_MS = 3_000;
export const POLL_GIVE_UP_MS = 30 * 60_000;
/** Inputs are small, so a task still not finished after this is treated as lost upstream. */
export const MAX_IMAGE_JOB_AGE_MS = 30 * 60_000;
export const MAX_VIDEO_JOB_AGE_MS = 6 * 60 * 60_000;
const SUBMIT_TIMEOUT_MS = 60_000;
const QUERY_TIMEOUT_MS = 30_000;
export const NO_KEY_MESSAGE = "Aidge API key is not configured. Add it in Global settings.";

const TASK_KINDS = {
  image: { complete: completeImageJob, fail: failImageJob, maxAgeMs: MAX_IMAGE_JOB_AGE_MS, maxAge: "30 minutes" },
  video: { complete: completeVideoJob, fail: failVideoJob, maxAgeMs: MAX_VIDEO_JOB_AGE_MS, maxAge: "6 hours" },
};

export async function submitTranslationTask(ctx: AppContext, jobId: string, built: BuiltAidgeRequest, inputUrl: string): Promise<void> {
  const outcome = await sendAidgeRequest(built, SUBMIT_TIMEOUT_MS);
  if (!findTranslationJob(ctx, jobId)) return;
  if (!outcome.ok) {
    failTranslationJob(ctx, jobId, { code: outcome.code ?? "RequestFailed", message: describeFailure(outcome) + publicUrlHint(inputUrl) }, outcome.requestId);
    return;
  }
  const taskId = outcome.data?.TaskId;
  if (typeof taskId !== "string" || !taskId) {
    failTranslationJob(ctx, jobId, { code: "NoTaskId", message: "Aidge accepted the request but returned no TaskId" }, outcome.requestId);
    return;
  }
  updateTranslationJob(ctx, jobId, { upstreamTaskId: taskId, requestId: outcome.requestId });
  scheduleTaskPoll(ctx, jobId);
}

export function scheduleTaskPoll(ctx: AppContext, jobId: string): void {
  const polling = ctx.translationPolling;
  if (polling.stopped) return;
  const isImage = findTranslationJob(ctx, jobId)?.kind === "image";
  const delayMs = isImage ? Math.min(IMAGE_POLL_INTERVAL_MS, polling.intervalMs) : polling.intervalMs;
  clearTimeout(polling.timers.get(jobId));
  const timer = setTimeout(() => {
    polling.timers.delete(jobId);
    if (!polling.stopped) trackBackground(ctx, jobId, () => pollTranslationTask(ctx, jobId));
  }, delayMs);
  polling.timers.set(jobId, timer);
}

/** Retries a transient failure until it has lasted POLL_GIVE_UP_MS, then fails the job. */
function retryOrFail(ctx: AppContext, jobId: string, error: TranslationError): void {
  const failing = ctx.translationPolling.failingSince;
  const since = failing.get(jobId) ?? Date.now();
  failing.set(jobId, since);
  if (Date.now() - since < POLL_GIVE_UP_MS) {
    scheduleTaskPoll(ctx, jobId);
    return;
  }
  failing.delete(jobId);
  failTranslationJob(ctx, jobId, { code: error.code, message: `Gave up polling after 30 minutes of failures: ${error.message}` });
}

export async function pollTranslationTask(ctx: AppContext, jobId: string): Promise<void> {
  const job = findTranslationJob(ctx, jobId);
  if (!job || job.status !== "running" || !job.upstreamTaskId) return;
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
  const kind = TASK_KINDS[job.kind];
  if (status === "COMPLETED") await kind.complete(ctx, job, data);
  else if (status === "FAILED") kind.fail(ctx, job, data);
  // The age limit is applied only after Aidge says "unfinished": a task may have completed while the app was off.
  else if (Date.now() - Date.parse(job.createdAt) > kind.maxAgeMs) {
    failTranslationJob(ctx, jobId, { code: "Timeout", message: `Aidge did not finish the task within ${kind.maxAge}; it was probably lost upstream` });
  } else scheduleTaskPoll(ctx, jobId);
}

/** Startup: resume polling jobs that have a TaskId; anything else that was running cannot finish. */
export function recoverTranslationJobs(ctx: AppContext): void {
  for (const job of runningTranslationJobs(ctx)) {
    if (job.upstreamTaskId) scheduleTaskPoll(ctx, job.id);
    else failTranslationJob(ctx, job.id, { code: "Interrupted", message: "Interrupted by server restart" });
  }
}

export function cancelTaskPoll(ctx: AppContext, jobId: string): void {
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
