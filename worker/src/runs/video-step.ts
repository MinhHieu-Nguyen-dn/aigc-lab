/**
 * Advances ONE video result: pending -> atomic queue-slot claim, resolve refs (data URI or
 * streamed oss:// upload) and submit the async task; running -> query the task, and on
 * SUCCEEDED stream the MP4 into R2. A submit answered with 429/5xx returns to pending with a
 * backoff. Running without a task id under an expired lease is recovered as interrupted,
 * never resubmitted.
 * Called by client steps, poll-on-read and the cron tick; a D1 lease prevents double work.
 */
import type { ModelResult } from "../../../src/server/run-store.ts";
import type { VideoCatalogModel } from "../../../src/server/video-catalog-store.ts";
import { concurrencyGroupOf, concurrencyLimitOf } from "../../../src/server/video-family-gate.ts";
import { abbreviatedRefUrl, buildVideoBody, type VideoInputRef } from "../../../src/server/video-payload-builder.ts";
import { createVideoTask, describeVideoRequest, queryVideoTask, submitErrorMessage, submitRetryDelayMs, taskOutput, type TaskOutput } from "../../../src/server/video-task-client.ts";
import { estimateVideoCost, outputSeconds, requestedSecondsFor } from "../../../src/server/video-cost-estimate.ts";
import { originOf } from "../lib/http.ts";
import { assetKey } from "../lib/r2.ts";
import { resultFileExt } from "../../../src/server/video-output-format.ts";
import { downloadLastFrame, downloadVideo } from "./video-download.ts";
import { fileUrlFor } from "../lib/files.ts";
import type { WorkerContext } from "../context.ts";
import { modelStudioAuth, type ModelStudioAuth } from "../context.ts";
import { getVideoCatalog } from "../store/catalog.ts";
import { claimVideoSubmit, findRunResult, markResultInterrupted, markRunDoneIfFinished, runExists, saveResult, touchResultPoll } from "../store/runs.ts";
import { runPrefix, slowedKey, snapshotDataUri, type SnapshotRef } from "./snapshot.ts";
import { uploadSnapshotToOss } from "./oss-upload.ts";
import { fetchPolicy, type UploadPolicy } from "../../../src/server/upload-policy.ts";
import { inlinesImageRefs } from "../../../src/server/video-catalog-optional-fields.ts";

const MAX_VIDEO_TASK_AGE_MS = 24 * 60 * 60_000;
const VIDEO_POLL_GIVE_UP_MS = 30 * 60_000;
const RETRYABLE_POLL_STATUSES = [401, 403];

/** `slowRefId` names the reference whose slowed copy is sent instead of the original. */
function snapshotFor(prefix: string, ref: VideoInputRef, slowRefId?: string): SnapshotRef {
  if (ref.id === slowRefId) return { key: slowedKey(prefix, ref) };
  const ext = (ref.filename.match(/\.[a-z0-9]+$/i)?.[0] ?? "").toLowerCase();
  return { key: assetKey(prefix + "inputs/" + ref.id + ext) };
}

async function resolveUrls(ctx: WorkerContext, auth: ModelStudioAuth, model: VideoCatalogModel, apiModel: string, prefix: string, refs: VideoInputRef[], slowRefId?: string): Promise<{ urls: Map<string, string>; ossResolve: boolean }> {
  const urls = new Map<string, string>();
  const isWanImage = (ref: VideoInputRef) => inlinesImageRefs(model) && ref.media === "image";
  // One policy fetch for the whole submit instead of one per ref (subrequest budget).
  let policy: UploadPolicy | undefined;
  if (refs.some((ref) => !isWanImage(ref))) {
    policy = await fetchPolicy(auth.endpoint, auth.apiKey, apiModel, AbortSignal.timeout(30_000));
  }
  for (const ref of refs) {
    const source = snapshotFor(prefix, ref, slowRefId);
    if (isWanImage(ref)) {
      urls.set(ref.id, await snapshotDataUri(ctx, source));
    } else {
      const ext = (ref.filename.match(/\.[a-z0-9]+$/i)?.[0] ?? ".bin").slice(1).toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
      urls.set(ref.id, await uploadSnapshotToOss(ctx, auth, apiModel, source, `${ref.id}.${ext}`, policy));
    }
  }
  return { urls, ossResolve: [...urls.values()].some((u) => u.startsWith("oss://")) };
}

/** False while a pending result is backing off after a 429/5xx submit. */
export const isSubmitDue = (result: ModelResult): boolean => !result.submitRetry || Date.now() >= result.submitRetry.retryAt;

async function submitVideo(ctx: WorkerContext, runId: string, modelKey: string, leaseToken: string): Promise<void> {
  const found = await findRunResult(ctx, runId, modelKey);
  // Re-checked under the lease: another executor may have just scheduled a later retry.
  if (!found || found.result.status !== "pending" || !isSubmitDue(found.result)) return;
  const retry = found.result.submitRetry;
  const models = (await getVideoCatalog(ctx)).models;
  // Results queued before the definition was recorded fall back to the live registry.
  const model = (found.result.modelSpec as VideoCatalogModel | undefined) ?? models.find((m) => m.key === modelKey);
  const auth = modelStudioAuth(ctx);
  if (!model || !auth) {
    await saveResult(ctx, runId, { ...found.result, status: "error", error: !auth ? "No API key configured on the server" : "Model no longer in the catalog" }, leaseToken);
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  // A model deleted while queued still has to count against its queue's slots. The queue is the
  // model's concurrency group (HappyWan models share one) or else its provider family.
  const group = concurrencyGroupOf(model);
  const groupKeys = [...new Set([modelKey, ...models.filter((m) => concurrencyGroupOf(m) === group).map((m) => m.key)])];
  // Atomic claim: the queue concurrency check and pending -> running happen in one D1
  // statement, so a client step and the cron tick cannot both take the last slot.
  if (!(await claimVideoSubmit(ctx, runId, modelKey, groupKeys, concurrencyLimitOf(model), leaseToken))) return; // retry next tick
  const genInputs = found.inputs as import("../../../src/server/video-payload-builder.ts").VideoGenerationInputs;
  const prefix = runPrefix(found.projectId, found.taskId, runId);
  let result: ModelResult = { ...found.result, status: "running", submitRetry: undefined };
  let persisted = false;
  try {
    const { urls, ossResolve } = await resolveUrls(ctx, auth, model, result.apiModel, prefix, genInputs.refs, found.inputs.slow?.refId);
    const { body } = buildVideoBody(model, genInputs, (ref) => urls.get(ref.id)!);
    const shown = buildVideoBody(model, genInputs, abbreviatedRefUrl).body;
    result = { ...result, request: describeVideoRequest(auth.endpoint, shown, ossResolve) };
    const submittedAt = new Date().toISOString();
    const outcome = await createVideoTask(auth.endpoint, auth.apiKey, body, ossResolve);
    result = { ...result, submittedAt, submitLatencyMs: outcome.latencyMs, httpStatus: outcome.httpStatus, requestId: outcome.requestId };
    if (!outcome.ok) {
      // No sleeping inside an invocation: the result goes back to "pending" (freeing its family
      // slot) and a later step or cron tick resubmits it once the backoff has passed.
      const attempts = (retry?.attempts ?? 0) + 1;
      const firstAttemptAt = retry?.firstAttemptAt ?? Date.parse(submittedAt);
      const delayMs = submitRetryDelayMs(outcome, attempts, Date.now() - firstAttemptAt);
      result = delayMs === null
        ? { ...result, status: "error", error: submitErrorMessage(outcome, attempts) }
        : { ...result, status: "pending", submitRetry: { attempts, firstAttemptAt, retryAt: Date.now() + delayMs } };
    } else {
      const out = taskOutput(outcome.data);
      if (!out.taskId) result = { ...result, status: "error", error: "Model Studio accepted the request but returned no task_id" };
      else {
        result = { ...result, upstreamTaskId: out.taskId, taskStatus: out.status || "PENDING" };
        // Persist the task id before ANY further work: a cut-off invocation must never resubmit.
        await saveResult(ctx, runId, result, leaseToken);
        persisted = true;
      }
    }
  } catch (err) {
    result = { ...result, status: "error", error: `Failed to submit the video task: ${(err as Error).message.split(auth.apiKey).join("***")}` };
  }
  if (!persisted) await saveResult(ctx, runId, result, leaseToken);
  await touchResultPoll(ctx, runId, modelKey);
  await markRunDoneIfFinished(ctx, runId);
}

function latencyFrom(result: ModelResult, out: TaskOutput): number | undefined {
  const parse = (t?: string) => (t ? Date.parse(t.replace(" ", "T")) : NaN);
  const upstream = parse(out.endTime) - parse(out.submitTime);
  if (Number.isFinite(upstream) && upstream >= 0) return Math.round(upstream);
  const submitted = result.submittedAt ? Date.parse(result.submittedAt) : NaN;
  return Number.isFinite(submitted) ? Date.now() - submitted : undefined;
}

async function pollVideo(ctx: WorkerContext, runId: string, modelKey: string, leaseToken: string): Promise<void> {
  const found = await findRunResult(ctx, runId, modelKey);
  if (!found || found.result.status !== "running" || !found.result.upstreamTaskId) return;
  let result = found.result;
  const taskId = result.upstreamTaskId;
  if (!taskId) return;
  const submitted = result.submittedAt ? Date.parse(result.submittedAt) : NaN;
  if (Number.isFinite(submitted) && Date.now() - submitted > MAX_VIDEO_TASK_AGE_MS) {
    await saveResult(ctx, runId, { ...result, status: "error", error: "Timeout: the video task did not finish within 24 hours" }, leaseToken);
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  const auth = modelStudioAuth(ctx);
  if (!auth) return retryOrFail(ctx, runId, result, "No API key configured on the server", leaseToken);
  const outcome = await queryVideoTask(auth.endpoint, auth.apiKey, taskId);
  await touchResultPoll(ctx, runId, modelKey);
  if (!outcome.ok) {
    if (outcome.transient || RETRYABLE_POLL_STATUSES.includes(outcome.httpStatus ?? 0)) return retryOrFail(ctx, runId, result, outcome.error ?? "Request failed", leaseToken);
    await saveResult(ctx, runId, { ...result, status: "error", error: outcome.error ?? "Task query failed" }, leaseToken);
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  const out = taskOutput(outcome.data);
  if (out.status === "SUCCEEDED") return completeVideo(ctx, runId, found, out, outcome.data?.usage, leaseToken);
  if (["FAILED", "CANCELED", "UNKNOWN"].includes(out.status)) {
    const reason = out.code || out.message ? `${out.code ?? out.status}: ${out.message ?? "no message"}` : `Task ${out.status.toLowerCase()}`;
    await saveResult(ctx, runId, { ...result, status: "error", taskStatus: out.status, error: reason, usage: outcome.data?.usage }, leaseToken);
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  if (out.status && out.status !== result.taskStatus) {
    result = { ...result, taskStatus: out.status, pollFailingSince: undefined };
    await saveResult(ctx, runId, result, leaseToken);
  }
}

async function retryOrFail(ctx: WorkerContext, runId: string, result: ModelResult, message: string, leaseToken: string): Promise<void> {
  const since = result.pollFailingSince ?? Date.now();
  if (Date.now() - since < VIDEO_POLL_GIVE_UP_MS) {
    await saveResult(ctx, runId, { ...result, pollFailingSince: since }, leaseToken);
    return;
  }
  await saveResult(ctx, runId, { ...result, status: "error", error: `Gave up polling after 30 minutes of failures: ${message}` }, leaseToken);
  await markRunDoneIfFinished(ctx, runId);
}

async function completeVideo(ctx: WorkerContext, runId: string, found: NonNullable<Awaited<ReturnType<typeof findRunResult>>>, out: TaskOutput, usage: unknown, leaseToken: string): Promise<void> {
  const base: ModelResult = { ...found.result, taskStatus: out.status, usage, latencyMs: latencyFrom(found.result, out), pollFailingSince: undefined };
  if (!out.videoUrl) {
    await saveResult(ctx, runId, { ...base, status: "error", error: "Task succeeded but returned no video_url" }, leaseToken);
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  if (!(await runExists(ctx, runId))) return;
  const models = (await getVideoCatalog(ctx)).models;
  const model = (base.modelSpec as VideoCatalogModel | undefined) ?? models.find((m) => m.key === base.modelKey);
  const params = found.inputs.videoParams;
  const ext = resultFileExt(base.payload as { parameters?: Record<string, unknown> } | null, params, model);
  const prefix = runPrefix(found.projectId, found.taskId, runId);
  const rel = `${prefix}${base.modelKey}-0.${ext}`;
  const dlStart = performance.now();
  let bytes: number;
  try {
    bytes = await downloadVideo(ctx, out.videoUrl, rel, ext);
  } catch (err) {
    await saveResult(ctx, runId, { ...base, status: "error", error: `Generated but could not download the video: ${(err as Error).message}` }, leaseToken);
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  // The last frame is a bonus: a failed download leaves the video result successful.
  const lastFrameRel = out.lastFrameUrl
    ? await downloadLastFrame(ctx, out.lastFrameUrl, `${prefix}${base.modelKey}-last`).catch((err) => {
      console.warn(`Last frame download failed for run ${runId}: ${(err as Error).message}`);
      return undefined;
    })
    : undefined;
  const requested = requestedSecondsFor(params, base.mode);
  const durationSec = outputSeconds(usage, model?.family) ?? requested;
  const estCost = model && params
    ? estimateVideoCost({ model, catalog: models, resolution: params.resolution, audio: params.audio, requestedSeconds: requested ?? 0, usage })
    : undefined;
  await saveResult(ctx, runId, {
    ...base, status: "ok", downloadMs: Math.round(performance.now() - dlStart),
    videos: [{
      url: fileUrlFor(rel), bytes, ...(durationSec !== undefined ? { durationSec } : {}), origin: originOf(out.videoUrl),
      ...(lastFrameRel ? { lastFrameUrl: fileUrlFor(lastFrameRel) } : {}),
      ...(found.inputs.slow ? { restore: { factor: found.inputs.slow.factor } } : {}),
    }],
    ...(estCost !== undefined ? { estCost } : {}),
  }, leaseToken);
  await markRunDoneIfFinished(ctx, runId);
}

/** One unit of video work for the step driver / cron, under the caller's lease. */
export async function executeVideoResult(ctx: WorkerContext, runId: string, modelKey: string, leaseToken: string): Promise<void> {
  const found = await findRunResult(ctx, runId, modelKey);
  if (!found) return;
  if (found.result.status === "pending") return submitVideo(ctx, runId, modelKey, leaseToken);
  if (found.result.status === "running" && found.result.upstreamTaskId) return pollVideo(ctx, runId, modelKey, leaseToken);
  // Running without a task id under an expired lease: the submitter died before persisting
  // a task id. Mark interrupted; never resubmit (the first call may have been paid).
  if (found.result.status === "running") { await markResultInterrupted(ctx, runId, found.result, leaseToken); return; }
}
