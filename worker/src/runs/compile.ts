/**
 * Compile preview + run snapshot for image and video tasks (async port of the Bun
 * task-compile-service / video-compile-service). All planning math is the shared pure
 * modules; only task/catalog reads go through the Worker stores.
 */
import type { CompiledTask } from "../../../src/server/task-compile-service.ts";
import type { CompiledVideoTask } from "../../../src/server/video-compile-service.ts";
import { compilePrompt, compileVideoPrompt } from "../../../src/server/prompt-compiler.ts";
import { planModel, type GenerationInputs } from "../../../src/server/upstream-payload-builder.ts";
import { planVideoModel, type VideoGenerationInputs } from "../../../src/server/video-payload-builder.ts";
import { validateModelKeys, validateN, validateSeed, validateSize } from "../../../src/server/generation-params-validation.ts";
import { detectVideoMode } from "../../../src/server/video-mode-detection.ts";
import { parseStoredVideoParams } from "../../../src/server/video-params-validation.ts";
import { slowDownPlan } from "../../../src/server/video-slow-down.ts";
import type { RunInputs } from "../../../src/server/run-store.ts";
import { HttpError } from "../lib/http.ts";
import type { WorkerContext } from "../context.ts";
import { getTask } from "../store/projects.ts";
import { getCatalog, getVideoCatalog } from "../store/catalog.ts";

export async function compileImageTask(ctx: WorkerContext, tid: string, requestedModels?: unknown): Promise<CompiledTask> {
  const task = await getTask(ctx, tid);
  const catalog = await getCatalog(ctx);
  const keys = validateModelKeys(requestedModels ?? task.models, catalog.models.map((m) => m.key), false);
  const models = keys.map((k) => catalog.models.find((m) => m.key === k)!);
  const size = validateSize(task.size);
  const n = validateN(task.n);
  const seed = validateSeed(task.seed);
  const { text, refOrder } = compilePrompt(task.prompt, task.refs.map((r) => r.id), catalog.refTemplate);
  if (!text.trim()) throw new HttpError(400, "Prompt is empty");
  const inputs: RunInputs = {
    prompt: task.prompt, compiledText: text, negativePrompt: task.negativePrompt,
    size, n, seed, promptExtend: task.promptExtend, refs: task.refs,
  };
  const genInputs: GenerationInputs = { ...inputs };
  const plans = new Map(models.map((m) => [m.key, planModel(m, genInputs)]));
  return { task, text, refOrder, inputs, models, plans };
}

export async function compileVideoTask(ctx: WorkerContext, tid: string, requestedModels?: unknown): Promise<CompiledVideoTask> {
  const task = await getTask(ctx, tid);
  const catalog = await getVideoCatalog(ctx);
  const keys = validateModelKeys(requestedModels ?? task.models, catalog.models.map((m) => m.key), false);
  const models = keys.map((k) => catalog.models.find((m) => m.key === k)!);
  const seed = validateSeed(task.seed);
  const videoParams = parseStoredVideoParams(JSON.stringify(task.videoParams));
  const mode = detectVideoMode(task.refs, videoParams.taskType);
  const slow = slowDownPlan(task.refs, videoParams);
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
