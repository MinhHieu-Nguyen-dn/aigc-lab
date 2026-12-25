/**
 * Turns a video task (+ optional model selection) into a validated generation snapshot: detected
 * mode, run inputs and a per-model plan (eligibility, omitted params, abbreviated payload).
 * Shared by the compile preview and the video runner.
 */
import type { AppContext } from "./app-context.ts";
import { HttpError } from "./http-utils.ts";
import { compileVideoPrompt } from "./prompt-compiler.ts";
import { getTask, type TaskJson } from "./project-task-store.ts";
import { validateModelKeys, validateSeed } from "./generation-params-validation.ts";
import type { RunInputs } from "./run-store.ts";
import { getVideoCatalog, type VideoCatalogModel, type VideoMode } from "./video-catalog-store.ts";
import { detectVideoMode } from "./video-mode-detection.ts";
import { parseStoredVideoParams } from "./video-params-validation.ts";
import { slowDownPlan } from "./video-slow-down.ts";
import { planVideoModel, type VideoGenerationInputs, type VideoModelPlan } from "./video-payload-builder.ts";

export interface CompiledVideoTask {
  task: TaskJson;
  mode: VideoMode;
  inputs: RunInputs;
  genInputs: VideoGenerationInputs;
  models: VideoCatalogModel[];
  plans: Map<string, VideoModelPlan>;
  /** The reference to send as a slowed copy, when slow-down is on. */
  slow: ReturnType<typeof slowDownPlan>;
}

export interface VideoCompileResponse {
  kind: "video";
  mode: VideoMode;
  perModel: Record<string, VideoModelPlan>;
}

export function compileVideoTask(ctx: AppContext, tid: string, requestedModels?: unknown): CompiledVideoTask {
  const task = getTask(ctx, tid);
  const catalog = getVideoCatalog(ctx.db);
  const keys = validateModelKeys(requestedModels ?? task.models, catalog.models.map((m) => m.key), false);
  const models = keys.map((k) => catalog.models.find((m) => m.key === k)!);

  // Re-validate stored params so a stale row can never produce an invalid request.
  const seed = validateSeed(task.seed);
  const videoParams = parseStoredVideoParams(JSON.stringify(task.videoParams));
  const mode = detectVideoMode(task.refs, videoParams.taskType);
  const slow = slowDownPlan(task.refs, videoParams);
  // Default templates: validates chips and gives the stored, model-neutral compiled text.
  const compiledText = compileVideoPrompt(task.prompt, task.refs);
  if (!compiledText.trim()) throw new HttpError(400, "Prompt is empty");

  const inputs: RunInputs = {
    prompt: task.prompt, compiledText, negativePrompt: task.negativePrompt, size: task.size, n: 1,
    seed, promptExtend: task.promptExtend, refs: task.refs, videoParams, mode,
  };
  const genInputs: VideoGenerationInputs = {
    prompt: task.prompt, negativePrompt: task.negativePrompt, seed, promptExtend: task.promptExtend, videoParams, mode, refs: task.refs,
  };
  const plans = new Map(models.map((m) => [m.key, planVideoModel(m, genInputs)]));
  return { task, mode, inputs, genInputs, models, plans, slow };
}

export function toVideoCompileResponse(compiled: CompiledVideoTask): VideoCompileResponse {
  const perModel: VideoCompileResponse["perModel"] = {};
  for (const m of compiled.models) perModel[m.key] = compiled.plans.get(m.key)!;
  return { kind: "video", mode: compiled.mode, perModel };
}
