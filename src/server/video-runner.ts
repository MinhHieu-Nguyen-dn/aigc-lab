/**
 * Video run executor. `startVideoRun` snapshots the task, persists the run (ineligible models
 * "skipped" up front, the rest "pending") and returns immediately. Each runnable model then waits for
 * a slot of its provider family, resolves its references (data URI or temporary OSS upload), submits
 * an asynchronous video-synthesis task and hands the task id to the poller.
 */
import type { AppContext } from "./app-context.ts";
import { newId, nowIso } from "./db.ts";
import { HttpError } from "./http-utils.ts";
import { loadAuth, resolveEffective, type EffectiveAuth } from "./model-studio-auth-store.ts";
import { findRunResult, getRun, insertRun, saveResult, type ModelResult, type RunJson } from "./run-store.ts";
import { compileVideoTask } from "./video-compile-service.ts";
import type { VideoCatalogModel } from "./video-catalog-store.ts";
import { acquireSlot, releaseSlot } from "./video-family-gate.ts";
import { VideoMediaResolver } from "./video-media-uploader.ts";
import { abbreviatedRefUrl, buildVideoBody, type VideoGenerationInputs } from "./video-payload-builder.ts";
import { createVideoTask, describeVideoRequest, taskOutput } from "./video-task-client.ts";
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

  const runId = newId("run");
  const results: ModelResult[] = compiled.models.map((m) => {
    const plan = compiled.plans.get(m.key)!;
    return {
      modelKey: m.key, label: m.label, apiModel: plan.apiModel, status: plan.ok ? "pending" : "skipped", mode: plan.mode,
      ...(plan.error ? { error: plan.error } : {}), images: [], videos: [], omittedParams: plan.omittedParams, payload: plan.payload,
    };
  });
  const runnable = compiled.models.filter((m) => compiled.plans.get(m.key)!.ok);
  insertRun(ctx, runId, tid, compiled.inputs, results, runnable.length ? "running" : "done");

  const job: VideoRunJob = { ctx, runId, auth, genInputs: compiled.genInputs, resolver: new VideoMediaResolver(ctx, auth.endpoint, auth.apiKey) };
  for (const model of runnable) {
    acquireSlot(ctx, model.family, resultKey(runId, model.key), () => trackVideoWork(ctx, runId, model.key, () => submitModel(job, model)));
  }
  return getRun(ctx, runId);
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
    const submittedAt = nowIso();
    const outcome = await createVideoTask(job.auth.endpoint, job.auth.apiKey, body, ossResolve);
    result = { ...result, submittedAt, submitLatencyMs: outcome.latencyMs, httpStatus: outcome.httpStatus, requestId: outcome.requestId };
    if (!outcome.ok) return finishResult(ctx, runId, { ...result, status: "error", error: outcome.error ?? "Request failed" });
    const out = taskOutput(outcome.data);
    if (!out.taskId) return finishResult(ctx, runId, { ...result, status: "error", error: "Model Studio accepted the request but returned no task_id" });
    result = { ...result, upstreamTaskId: out.taskId, taskStatus: out.status || "PENDING" };
    saveResult(ctx, runId, result);
    scheduleVideoTaskPoll(ctx, runId, model.key);
  } catch (err) {
    finishResult(ctx, runId, { ...result, status: "error", error: `Failed to submit: ${(err as Error).message}` });
  }
}

