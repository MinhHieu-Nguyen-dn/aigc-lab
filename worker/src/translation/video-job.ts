/**
 * Worker port of the video path of src/server/translation-task-poller.ts: submit VideoTranslation (returns a
 * TaskId), then one QueryAsyncTaskResult per step/cron tick — the Free plan has no timers, so
 * client steps, cron and poll-on-read replace the polling loop. Transient failures (network,
 * 429, 5xx, missing key) leave the job running for a later attempt; a job still unfinished
 * MAX_VIDEO_JOB_AGE_MS after creation fails with "Timeout". `Success` can be true while
 * `Status` is FAILED, so the status is always checked (case-insensitive, like Bun).
 */
import { describeFailure, isTransientFailure, sendAidgeRequest } from "../../../src/server/aidge-client.ts";
import { buildAidgeRequest } from "../../../src/server/aidge-request-builder.ts";
import { publicUrlHint } from "../../../src/server/translation-input-validation.ts";
import { aidgeAuth, type WorkerContext } from "../context.ts";
import {
  failTranslationJob, findTranslationJob, updateTranslationJob, type TranslationJob,
} from "../store/translations.ts";
import { claimVideoSubmitAttempt, markTranslationJobInterrupted, touchJobPoll } from "../store/translation-leases.ts";
import { completeVideoJob, failVideoJob } from "./video-result.ts";

export const MAX_VIDEO_JOB_AGE_MS = 6 * 60 * 60_000;
const SUBMIT_TIMEOUT_MS = 60_000;
const QUERY_TIMEOUT_MS = 30_000;

async function submitVideoTask(ctx: WorkerContext, job: TranslationJob, leaseToken: string): Promise<void> {
  const built = buildAidgeRequest(aidgeAuth(ctx), job.request?.headers["x-acs-action"] ?? "VideoTranslation", job.request?.params ?? {});
  const outcome = await sendAidgeRequest(built, SUBMIT_TIMEOUT_MS);
  if (!(await findTranslationJob(ctx, job.id))) return;
  if (!outcome.ok) {
    await failTranslationJob(ctx, job.id,
      { code: outcome.code ?? "RequestFailed", message: describeFailure(outcome) + publicUrlHint(String(job.input.videoUrl ?? "")) },
      outcome.requestId, leaseToken);
    return;
  }
  const taskId = outcome.data?.TaskId;
  if (typeof taskId !== "string" || !taskId) {
    await failTranslationJob(ctx, job.id, { code: "NoTaskId", message: "Aidge accepted the request but returned no TaskId" }, outcome.requestId, leaseToken);
    return;
  }
  await updateTranslationJob(ctx, job.id, { upstreamTaskId: taskId, requestId: outcome.requestId }, leaseToken);
}

/**
 * One video step: submit when there is no TaskId yet, otherwise one task query. `downloads`
 * gates the media copies: quick polls (poll-on-read) only query; steps and cron complete.
 */
export async function runVideoStep(ctx: WorkerContext, job: TranslationJob, downloads: boolean, leaseToken: string): Promise<void> {
  if (!job.upstreamTaskId) {
    // Only the executor that atomically claims the first submit attempt may make the paid
    // call. A running job whose attempt was cut off (last_poll_at set, no TaskId) belongs
    // to a dead submitter: recover it as interrupted, never resubmit.
    if (!(await claimVideoSubmitAttempt(ctx, job.id, leaseToken))) {
      await markTranslationJobInterrupted(ctx, job.id, leaseToken);
      return;
    }
    return submitVideoTask(ctx, job, leaseToken);
  }
  if (Date.now() - Date.parse(job.createdAt) > MAX_VIDEO_JOB_AGE_MS) {
    await failTranslationJob(ctx, job.id, { code: "Timeout", message: "Aidge did not finish the task within 6 hours; it was probably lost upstream" }, undefined, leaseToken);
    return;
  }
  const conn = aidgeAuth(ctx);
  // The key may be re-added to the server secrets, so a missing key is retried like a transient failure.
  if (!conn.apiKey) return;
  const built = buildAidgeRequest(conn, "QueryAsyncTaskResult", { TaskId: job.upstreamTaskId });
  const outcome = await sendAidgeRequest(built, QUERY_TIMEOUT_MS);
  await touchJobPoll(ctx, job.id);
  if (!(await findTranslationJob(ctx, job.id))) return;
  if (!outcome.ok) {
    if (!isTransientFailure(outcome)) {
      await failTranslationJob(ctx, job.id, { code: outcome.code ?? "RequestFailed", message: describeFailure(outcome) }, outcome.requestId, leaseToken);
    }
    return;
  }
  const data = outcome.data ?? {};
  const status = typeof data.Status === "string" ? data.Status.toUpperCase() : "";
  if (status === "COMPLETED") {
    if (downloads) await completeVideoJob(ctx, job, data, leaseToken);
  } else if (status === "FAILED") {
    await failVideoJob(ctx, job, data, leaseToken);
  }
}
