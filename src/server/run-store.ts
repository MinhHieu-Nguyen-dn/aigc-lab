/**
 * Runs and per-model results persistence. Each ModelResult is its own row so
 * parallel model completions write independently; GET assembles the Run JSON.
 * Video results carry `videos` (images stays []) plus the upstream async task id and status.
 */
import type { AppContext } from "./app-context.ts";
import { nowIso } from "./db.ts";
import { HttpError } from "./http-utils.ts";
import { ratingsForRun } from "./image-rating-store.ts";
import type { RefJson } from "./ref-store.ts";
import type { RecordedRequest } from "./model-client.ts";
import type { UpstreamBody } from "./upstream-payload-builder.ts";
import type { VideoCatalogModel, VideoMode } from "./video-catalog-store.ts";
import type { VideoUpstreamBody } from "./video-payload-builder.ts";
import type { VideoParams } from "./video-params-validation.ts";
import type { CatalogModel } from "./catalog-store.ts";

export type ResultStatus = "pending" | "running" | "ok" | "error" | "skipped";

export interface ResultImage {
  url: string;
  width: number;
  height: number;
  bytes: number;
  /** Where the provider hosted the image: scheme, host and path without the signed query string. */
  origin?: string;
  /** Merged in from the ratings table when a run is read; never stored in the result JSON. */
  rating?: "like" | "dislike";
  /** Set on read when the stored file expired (Worker R2 lifecycle); never persisted. */
  expired?: boolean;
}

export interface ResultVideo {
  url: string;
  bytes: number;
  durationSec?: number;
  width?: number;
  height?: number;
  /** Provider location without the signed query string. */
  origin?: string;
  /** Stored copy of the video's last frame, when the request asked for it (`return_last_frame`). */
  lastFrameUrl?: string;
  /** Set while `url` is still the slowed edit: the browser has yet to restore the speed and audio. */
  restore?: { factor: number };
  /** The slowed edit as the model returned it, once `url` is the restored video. Never shared. */
  slowed?: { url: string; factor: number };
  /** Merged in from the ratings table when a run is read; never stored in the result JSON. */
  rating?: "like" | "dislike";
  /** Set on read when the stored file expired (Worker R2 lifecycle); never persisted. */
  expired?: boolean;
}

export interface ModelResult {
  modelKey: string;
  label: string;
  apiModel: string;
  status: ResultStatus;
  error?: string;
  httpStatus?: number;
  latencyMs?: number;
  downloadMs?: number;
  requestId?: string;
  images: ResultImage[];
  imageCount?: number;
  seed?: number;
  rewriteStatus?: unknown;
  rewrittenPrompt?: string;
  usage?: unknown;
  estCost?: number;
  omittedParams: string[];
  payload: UpstreamBody | VideoUpstreamBody | null;
  /** Full API request as sent (API key hidden, reference images abbreviated). Absent for results stored before it was recorded and for skipped models. */
  request?: RecordedRequest;
  /** Video results only. */
  mode?: VideoMode;
  upstreamTaskId?: string;
  /** Last upstream task status: PENDING, RUNNING, SUCCEEDED, FAILED, CANCELED, UNKNOWN. */
  taskStatus?: string;
  /** When the create call was sent (ISO); `latencyMs` runs from here to the terminal status. */
  submittedAt?: string;
  /** Worker only: epoch ms of the first consecutive transient poll failure (retry bookkeeping). */
  pollFailingSince?: number;
  /** Worker only: backoff state while a create call answered with 429/5xx waits to be resubmitted (status "pending"). */
  submitRetry?: { attempts: number; firstAttemptAt: number; retryAt: number };
  /** Worker only: the registry entry as it was when the run started, so deleting or editing it does not break queued work. Not returned to clients. */
  modelSpec?: CatalogModel | VideoCatalogModel;
  submitLatencyMs?: number;
  videos?: ResultVideo[];
}

export interface RunInputs {
  prompt: string;
  compiledText: string;
  negativePrompt: string;
  size: string;
  n: number;
  seed: number | null;
  promptExtend: boolean;
  refs: RefJson[];
  /** Video runs only. */
  videoParams?: VideoParams;
  mode?: VideoMode;
  /** Set when the model was given a slowed copy of a reference; `sourceUrl` is this run's copy of the original. */
  slow?: { refId: string; factor: number; sourceUrl: string };
}

export interface RunJson {
  id: string;
  taskId: string;
  createdAt: string;
  status: "running" | "done";
  kind: "image" | "video";
  inputs: RunInputs;
  results: ModelResult[];
}

interface RunRow { id: string; task_id: string; created_at: string; status: "running" | "done"; inputs: string }

export function insertRun(ctx: AppContext, id: string, taskId: string, inputs: RunInputs, results: ModelResult[], status: RunJson["status"]): void {
  const insertResult = ctx.db.query("INSERT INTO run_results (run_id, model_key, idx, data) VALUES (?, ?, ?, ?)");
  ctx.db.transaction(() => {
    ctx.db.query("INSERT INTO runs (id, task_id, created_at, status, inputs) VALUES (?, ?, ?, ?, ?)").run(id, taskId, nowIso(), status, JSON.stringify(inputs));
    results.forEach((r, i) => insertResult.run(id, r.modelKey, i, JSON.stringify(r)));
  })();
}

/** Silently ignores runs deleted meanwhile (task deleted during a run). */
export function saveResult(ctx: AppContext, runId: string, result: ModelResult): void {
  // Ratings live in image_ratings; a rating merged in by assemble() must never be persisted here.
  const stored: ModelResult = { ...result, images: result.images.map(({ rating: _rating, ...image }) => image) };
  if (result.videos) stored.videos = result.videos.map(({ rating: _rating, ...video }) => video);
  ctx.db.query("UPDATE run_results SET data = ? WHERE run_id = ? AND model_key = ?").run(JSON.stringify(stored), runId, result.modelKey);
}

/** False once the run (or its task/project) was deleted; runners use it to stop writing files. */
export function runExists(ctx: AppContext, runId: string): boolean {
  return !!ctx.db.query("SELECT 1 FROM runs WHERE id = ?").get(runId);
}

export function markRunDone(ctx: AppContext, runId: string): void {
  ctx.db.query("UPDATE runs SET status = 'done' WHERE id = ?").run(runId);
}

function assemble(ctx: AppContext, row: RunRow): RunJson {
  const results = ctx.db
    .query<{ data: string }, [string]>("SELECT data FROM run_results WHERE run_id = ? ORDER BY idx ASC")
    .all(row.id)
    .map((r) => JSON.parse(r.data) as ModelResult);
  const ratings = ratingsForRun(ctx, row.id);
  for (const result of results) {
    // Image and video results share the rating index space; a result only ever has one of the two.
    for (const item of [...result.images, ...(result.videos ?? [])].entries()) {
      const rating = ratings.get(`${result.modelKey}#${item[0]}`);
      if (rating) item[1].rating = rating;
    }
  }
  const inputs = JSON.parse(row.inputs) as RunInputs;
  return { id: row.id, taskId: row.task_id, createdAt: row.created_at, status: row.status, kind: inputs.mode ? "video" : "image", inputs, results };
}

export function getRun(ctx: AppContext, runId: string): RunJson {
  const row = ctx.db.query<RunRow, [string]>("SELECT * FROM runs WHERE id = ?").get(runId);
  if (!row) throw new HttpError(404, "Run not found");
  return assemble(ctx, row);
}

export function listRuns(ctx: AppContext, taskId: string): RunJson[] {
  return ctx.db
    .query<RunRow, [string]>("SELECT * FROM runs WHERE task_id = ? ORDER BY created_at DESC, rowid DESC")
    .all(taskId)
    .map((row) => assemble(ctx, row));
}

export interface ResumableVideoResult {
  runId: string;
  modelKey: string;
}

/**
 * On startup, runs left "running" by a previous process: video results already submitted upstream
 * (running with an async task id) keep running and are returned so their polling resumes; every other
 * unfinished result is marked as an interrupted error, and runs with nothing left to resume are closed.
 */
export function recoverInterruptedRuns(ctx: AppContext): ResumableVideoResult[] {
  const resumable: ResumableVideoResult[] = [];
  const rows = ctx.db.query<RunRow, []>("SELECT * FROM runs WHERE status = 'running'").all();
  for (const row of rows) {
    let resumes = false;
    for (const result of assemble(ctx, row).results) {
      if (result.status === "running" && result.upstreamTaskId) {
        resumable.push({ runId: row.id, modelKey: result.modelKey });
        resumes = true;
      } else if (result.status === "pending" || result.status === "running") {
        saveResult(ctx, row.id, { ...result, status: "error", error: "Interrupted: the server stopped before this model finished" });
      }
    }
    if (!resumes) markRunDone(ctx, row.id);
  }
  return resumable;
}

/** Closes the run once no result is pending or running any more. */
export function markRunDoneIfFinished(ctx: AppContext, runId: string): void {
  const rows = ctx.db.query<{ data: string }, [string]>("SELECT data FROM run_results WHERE run_id = ?").all(runId);
  const unfinished = rows.some((r) => {
    const status = (JSON.parse(r.data) as ModelResult).status;
    return status === "pending" || status === "running";
  });
  if (!unfinished) markRunDone(ctx, runId);
}

/** One stored result plus its run inputs and where the run lives (for background video work). */
export function findRunResult(ctx: AppContext, runId: string, modelKey: string): { result: ModelResult; inputs: RunInputs; taskId: string; projectId: string } | null {
  const row = ctx.db
    .query<{ data: string; inputs: string; task_id: string; project_id: string }, [string, string]>(
      `SELECT rr.data, r.inputs, r.task_id, t.project_id FROM run_results rr JOIN runs r ON r.id = rr.run_id
       JOIN tasks t ON t.id = r.task_id WHERE rr.run_id = ? AND rr.model_key = ?`,
    )
    .get(runId, modelKey);
  if (!row) return null;
  return { result: JSON.parse(row.data) as ModelResult, inputs: JSON.parse(row.inputs) as RunInputs, taskId: row.task_id, projectId: row.project_id };
}
