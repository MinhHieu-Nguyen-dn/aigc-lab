/**
 * Run creation: snapshot inputs + refs, persist pending/skipped results, return 202-style
 * RunJson. Execution itself happens in client-driven steps, poll-on-read and the cron tick
 * (Free plan has no long-lived background pollers).
 */
import type { ModelResult, RunJson } from "../../../src/server/run-store.ts";
import { HttpError } from "../lib/http.ts";
import { newId } from "../lib/d1.ts";
import type { WorkerContext } from "../context.ts";
import { modelStudioAuth } from "../context.ts";
import { getTask } from "../store/projects.ts";
import { getRun, insertRun } from "../store/runs.ts";
import { compileImageTask, compileVideoTask } from "./compile.ts";
import { assertSlowInput, snapshotRefs, snapshotSlowInput } from "./snapshot.ts";

export async function startRun(ctx: WorkerContext, tid: string, requestedModels?: unknown): Promise<RunJson> {
  const task = await getTask(ctx, tid);
  return task.kind === "video" ? startVideoRun(ctx, tid, requestedModels) : startImageRun(ctx, tid, requestedModels);
}

async function startImageRun(ctx: WorkerContext, tid: string, requestedModels?: unknown): Promise<RunJson> {
  const compiled = await compileImageTask(ctx, tid, requestedModels);
  const auth = modelStudioAuth(ctx);
  if (!auth) throw new HttpError(400, "No API key configured; set credentials before running");
  const runId = newId("run");
  await snapshotRefs(ctx, compiled.task.projectId, tid, runId, compiled.inputs.refs);
  const results: ModelResult[] = compiled.models.map((m) => {
    const plan = compiled.plans.get(m.key)!;
    return {
      modelKey: m.key, label: m.label, apiModel: m.apiModel, status: plan.ok ? "pending" : "skipped",
      ...(plan.error ? { error: plan.error } : {}), images: [], omittedParams: plan.omittedParams, payload: plan.payload, modelSpec: m,
    };
  });
  const runnable = compiled.models.some((m) => compiled.plans.get(m.key)!.ok);
  await insertRun(ctx, runId, tid, compiled.inputs, results, runnable ? "running" : "done");
  return getRun(ctx, runId);
}

async function startVideoRun(ctx: WorkerContext, tid: string, requestedModels?: unknown): Promise<RunJson> {
  const compiled = await compileVideoTask(ctx, tid, requestedModels);
  const auth = modelStudioAuth(ctx);
  if (!auth) throw new HttpError(400, "No API key configured; set credentials before running");
  const { slow } = compiled;
  if (slow) await assertSlowInput(ctx, compiled.task, slow);
  const runId = newId("run");
  await snapshotRefs(ctx, compiled.task.projectId, tid, runId, compiled.inputs.refs);
  const inputs = slow ? { ...compiled.inputs, slow: await snapshotSlowInput(ctx, compiled.task, runId, slow) } : compiled.inputs;
  const results: ModelResult[] = compiled.models.map((m) => {
    const plan = compiled.plans.get(m.key)!;
    return {
      modelKey: m.key, label: m.label, apiModel: plan.apiModel, status: plan.ok ? "pending" : "skipped", mode: plan.mode,
      ...(plan.error ? { error: plan.error } : {}), images: [], videos: [], omittedParams: plan.omittedParams, payload: plan.payload, modelSpec: m,
    };
  });
  const runnable = compiled.models.some((m) => compiled.plans.get(m.key)!.ok);
  await insertRun(ctx, runId, tid, inputs, results, runnable ? "running" : "done");
  return getRun(ctx, runId);
}
