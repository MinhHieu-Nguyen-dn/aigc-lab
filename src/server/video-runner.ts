/**
 * Video run executor. `startVideoRun` snapshots the task and its reference files (see
 * video-run-input-snapshot), persists the run (ineligible models "skipped" up front, the rest
 * "pending") and returns immediately. Each runnable model then waits for
 * a slot of its provider family, resolves its references (data URI or temporary OSS upload), submits
 * an asynchronous video-synthesis task (retrying 429/5xx with backoff) and hands the task id to the poller.
 */
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AppContext } from "./app-context.ts";
import { newId, nowIso } from "./db.ts";
import { HttpError } from "./http-utils.ts";
import { loadAuth, resolveEffective, type EffectiveAuth } from "./model-studio-auth-store.ts";
import { fileUrl, runDir } from "./paths.ts";
import { findRunResult, getRun, insertRun, saveResult, type ModelResult, type RunInputs, type RunJson } from "./run-store.ts";
import { compileVideoTask } from "./video-compile-service.ts";
import type { VideoCatalogModel } from "./video-catalog-store.ts";
import { acquireSlot, releaseSlot } from "./video-family-gate.ts";
import { VideoMediaResolver } from "./video-media-uploader.ts";
import { abbreviatedRefUrl, buildVideoBody, type VideoGenerationInputs } from "./video-payload-builder.ts";
import { RUN_INPUTS_DIR, snapshotRunInputs, type RunRefSource } from "./video-run-input-snapshot.ts";
import { requireSlowInput } from "./video-slow-down-files.ts";
import { createVideoTask, describeVideoRequest, submitErrorMessage, submitRetryDelayMs, taskOutput, type VideoCallOutcome } from "./video-task-client.ts";
import { finishResult, resultKey, scheduleVideoTaskPoll, trackVideoWork } from "./video-task-poller.ts";

interface VideoRunJob {
  ctx: AppContext;
  runId: string;
  auth: EffectiveAuth;
  genInputs: VideoGenerationInputs;
  resolver: VideoMediaResolver;
}

export function startVideoRun(ctx: AppContext, tid: string, requestedModels?: unknown): RunJson {
  const compiled = compileVideoTask(ctx, tid, requestedModels);
  const auth = resolveEffective(loadAuth(ctx.imagesDir), compiled.task.projectId);
  if (!auth || !auth.apiKey) throw new HttpError(400, "No API key configured; set credentials before running");

  const { slow } = compiled;
  const slowPath = slow ? requireSlowInput(ctx, compiled.task, slow.ref, slow.factor) : undefined;

  const runId = newId("run");
  const results: ModelResult[] = compiled.models.map((m) => {
    const plan = compiled.plans.get(m.key)!;
    return {
      modelKey: m.key, label: m.label, apiModel: plan.apiModel, status: plan.ok ? "pending" : "skipped", mode: plan.mode,
      ...(plan.error ? { error: plan.error } : {}), images: [], videos: [], omittedParams: plan.omittedParams, payload: plan.payload,
    };
  });
  const runnable = compiled.models.filter((m) => compiled.plans.get(m.key)!.ok);
  // Snapshot before the run row exists, so a missing ref fails the request instead of leaving a stuck run.
  const dir = runDir(ctx.imagesDir, compiled.task.projectId, tid, runId);
  const sources = runnable.length
    ? snapshotRunInputs(ctx, dir, compiled.genInputs.refs, slow && slowPath ? { refId: slow.ref.id, path: slowPath } : undefined)
    : new Map<string, RunRefSource>();
  const sent = slow && sources.get(slow.ref.id);
  const inputs: RunInputs = sent
    ? { ...compiled.inputs, slow: { refId: slow.ref.id, factor: slow.factor, sourceUrl: fileUrl(ctx.imagesDir, join(dir, RUN_INPUTS_DIR, basename(sent.path))) } }
    : compiled.inputs;
  insertRun(ctx, runId, tid, inputs, results, runnable.length ? "running" : "done");

  const resolver = new VideoMediaResolver(sources, auth.endpoint, auth.apiKey, ctx.videoPolling.abort.signal);
  const job: VideoRunJob = { ctx, runId, auth, genInputs: compiled.genInputs, resolver };
  for (const model of runnable) {
    acquireSlot(ctx, model, resultKey(runId, model.key), () => trackVideoWork(ctx, runId, model.key, () => submitModel(job, model)));
  }
  return getRun(ctx, runId);
}

/**
 * The create call, repeated with backoff while Model Studio answers 429/5xx (the model keeps its
 * family slot meanwhile). Returns null when nothing may be submitted any more: the app is stopping
 * (the result stays "running" without a task id, which the next start marks as interrupted) or the
 * run was deleted. A stop during the backoff rejects the sleep.
 */
async function createWithRetry(ctx: AppContext, runId: string, modelKey: string, create: () => Promise<VideoCallOutcome>) {
  const firstAttemptAt = Date.now();
  for (let attempts = 1; ; attempts++) {
    // Never create a billable upstream task while shutting down.
    if (ctx.videoPolling.stopped) return null;
    const submittedAt = nowIso();
    const outcome = await create();
    const delayMs = submitRetryDelayMs(outcome, attempts, Date.now() - firstAttemptAt, ctx.videoPolling.submitRetryBaseMs);
    if (delayMs === null) return { submittedAt, outcome, attempts };
    await sleep(delayMs, undefined, { signal: ctx.videoPolling.abort.signal });
    if (!findRunResult(ctx, runId, modelKey)) {
      releaseSlot(ctx, resultKey(runId, modelKey));
      return null;
    }
  }
}

async function submitModel(job: VideoRunJob, model: VideoCatalogModel): Promise<void> {
  const { ctx, runId } = job;
  const found = findRunResult(ctx, runId, model.key);
  // The run may have been deleted while this model waited for a slot.
  if (!found || found.result.status !== "pending") return releaseSlot(ctx, resultKey(runId, model.key));
  let result: ModelResult = { ...found.result, status: "running" };
  saveResult(ctx, runId, result);
  try {
    const { urls, ossResolve } = await job.resolver.resolve(model, result.apiModel, job.genInputs.refs);
    const { body } = buildVideoBody(model, job.genInputs, (ref) => urls.get(ref.id)!);
    // The recorded body uses the abbreviated media stand-ins, never data URIs or upload keys.
    const shown = buildVideoBody(model, job.genInputs, abbreviatedRefUrl).body;
    result = { ...result, request: describeVideoRequest(job.auth.endpoint, shown, ossResolve) };
    const submitted = await createWithRetry(ctx, runId, model.key, () => createVideoTask(job.auth.endpoint, job.auth.apiKey, body, ossResolve));
    if (!submitted) return;
    const { submittedAt, outcome, attempts } = submitted;
    result = { ...result, submittedAt, submitLatencyMs: outcome.latencyMs, httpStatus: outcome.httpStatus, requestId: outcome.requestId };
    if (!outcome.ok) return finishResult(ctx, runId, { ...result, status: "error", error: submitErrorMessage(outcome, attempts) });
    const out = taskOutput(outcome.data);
    if (!out.taskId) return finishResult(ctx, runId, { ...result, status: "error", error: "Model Studio accepted the request but returned no task_id" });
    result = { ...result, upstreamTaskId: out.taskId, taskStatus: out.status || "PENDING" };
    saveResult(ctx, runId, result);
    scheduleVideoTaskPoll(ctx, runId, model.key);
  } catch (err) {
    // An upload aborted by app stop is an interruption, not a model failure (see above).
    if (ctx.videoPolling.stopped) return;
    finishResult(ctx, runId, { ...result, status: "error", error: `Failed to submit: ${(err as Error).message}` });
  }
}

