/**
 * Translation job use-cases behind the HTTP routes: validate input, persist a "running" job with the
 * recorded request (key hidden), and start the upstream work in the background (tracked in
 * `ctx.pendingRuns`). Deleting a job stops its poller and removes its files.
 */
import type { AppContext } from "./app-context.ts";
import { resolveAidgeConnection } from "./aidge-auth-store.ts";
import { buildAidgeRequest } from "./aidge-request-builder.ts";
import { getTranslationCatalog, resolveTranslationModel } from "./translation-catalog-store.ts";
import { newId } from "./db.ts";
import { HttpError } from "./http-utils.ts";
import { trackBackground } from "./translation-background-task.ts";
import { removeTranslationDir } from "./translation-file-download.ts";
import { parseImageTranslationBody, parseVideoTranslationBody } from "./translation-input-validation.ts";
import {
  deleteTranslationJobRow, getTranslationJob, insertTranslationJob, type TranslationJob, type TranslationKind,
} from "./translation-job-store.ts";
import { cancelTaskPoll, NO_KEY_MESSAGE, submitTranslationTask } from "./translation-task-poller.ts";

function requireConnection(ctx: AppContext) {
  const conn = resolveAidgeConnection(ctx.imagesDir);
  if (!conn.apiKey) throw new HttpError(400, NO_KEY_MESSAGE);
  return conn;
}

export function startImageTranslation(ctx: AppContext, body: Record<string, unknown>): TranslationJob {
  const { input, params } = parseImageTranslationBody(body);
  const { action } = resolveTranslationModel(getTranslationCatalog(ctx.db), "image", body.model);
  // Async: a task id comes back at once, so a slow translation is not cut off by the 60s synchronous
  // limit and the job survives an app restart.
  const built = buildAidgeRequest(requireConnection(ctx), action, { ...params, Async: true });
  const id = newId("tj");
  const job = insertTranslationJob(ctx, id, "image", input, built.recorded);
  trackBackground(ctx, id, () => submitTranslationTask(ctx, id, built, input.imageUrl));
  return job;
}

export function startVideoTranslation(ctx: AppContext, body: Record<string, unknown>): TranslationJob {
  const { input, params } = parseVideoTranslationBody(body);
  const { action } = resolveTranslationModel(getTranslationCatalog(ctx.db), "video", body.model);
  const built = buildAidgeRequest(requireConnection(ctx), action, params);
  const id = newId("tj");
  const job = insertTranslationJob(ctx, id, "video", input, built.recorded);
  trackBackground(ctx, id, () => submitTranslationTask(ctx, id, built, input.videoUrl));
  return job;
}

export function parseKindFilter(raw: string | null): TranslationKind | undefined {
  if (raw === null || raw === "") return undefined;
  if (raw !== "image" && raw !== "video") throw new HttpError(400, "'kind' must be \"image\" or \"video\"");
  return raw;
}

export function deleteTranslationJob(ctx: AppContext, id: string): void {
  getTranslationJob(ctx, id);
  cancelTaskPoll(ctx, id);
  deleteTranslationJobRow(ctx, id);
  removeTranslationDir(ctx.imagesDir, id);
}
