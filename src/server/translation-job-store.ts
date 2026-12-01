/**
 * Persistence of Aidge translation jobs (`translation_jobs`): one row per image or video job with
 * JSON columns for the normalised input, the result, the error and the recorded request (key hidden).
 * `estimatedCostUsd` is derived on read from the kind, input and result.
 */
import type { AppContext } from "./app-context.ts";
import type { RecordedAidgeRequest } from "./aidge-request-builder.ts";
import { nowIso } from "./db.ts";
import { HttpError, isRecord } from "./http-utils.ts";

export type TranslationKind = "image" | "video";
export type TranslationStatus = "running" | "done" | "error";

export interface TranslationError {
  code: string;
  message: string;
}

export interface TranslatedImage {
  language: string;
  /** Local copy under `/files/translations/...`; null when the download failed. */
  url: string | null;
  remoteUrl: string;
  /** Why the local copy is missing. */
  note?: string;
}

export interface ImageTranslationResult {
  images: TranslatedImage[];
  sourceUrl: string;
  textAreas: Array<{ source: string; translated: string }>;
  usage: unknown;
}

export interface VideoTranslationResult {
  videoUrl: string | null;
  remoteVideoUrl: string | null;
  audioUrl?: string | null;
  remoteAudioUrl?: string;
  durationSec?: number;
  usage: unknown;
  upstreamStatus: string;
  note?: string;
}

export interface TranslationJob {
  id: string;
  kind: TranslationKind;
  status: TranslationStatus;
  createdAt: string;
  updatedAt: string;
  input: Record<string, unknown>;
  upstreamTaskId?: string;
  requestId?: string;
  error?: TranslationError;
  estimatedCostUsd: number | null;
  request: RecordedAidgeRequest | null;
  result?: ImageTranslationResult | VideoTranslationResult;
}

export interface TranslationJobPatch {
  status?: TranslationStatus;
  result?: ImageTranslationResult | VideoTranslationResult;
  error?: TranslationError;
  upstreamTaskId?: string;
  requestId?: string;
}

interface JobRow {
  id: string; kind: TranslationKind; status: TranslationStatus; input: string; result: string | null; error: string | null;
  upstream_task_id: string | null; request_id: string | null; request: string | null; created_at: string; updated_at: string;
}

export const IMAGE_PRICE_USD = 0.013;
const VIDEO_RATE_USD: Record<string, number> = { speech: 0.015, visual: 0.024, both: 0.039 };

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Per-second video rate for the requested capabilities. */
export function videoRateUsd(capabilities: unknown): number | null {
  if (!Array.isArray(capabilities)) return null;
  const speech = capabilities.includes("speech");
  const visual = capabilities.includes("visual");
  return VIDEO_RATE_USD[speech && visual ? "both" : speech ? "speech" : visual ? "visual" : ""] ?? null;
}

function estimateCost(kind: TranslationKind, status: TranslationStatus, input: Record<string, unknown>, result: unknown): number | null {
  if (status !== "done" || !isRecord(result)) return null;
  if (kind === "image") {
    const processed = isRecord(result.usage) ? result.usage.ProcessedImageCount : undefined;
    const count = typeof processed === "number" ? processed : Array.isArray(result.images) ? result.images.length : 0;
    return round6(IMAGE_PRICE_USD * count);
  }
  const rate = videoRateUsd(input.capabilities);
  return rate !== null && typeof result.durationSec === "number" ? round6(rate * result.durationSec) : null;
}

const parse = (text: string | null): unknown => (text === null ? undefined : JSON.parse(text));

function toJob(row: JobRow): TranslationJob {
  const input = parse(row.input);
  const safeInput = isRecord(input) ? input : {};
  const result = parse(row.result) as TranslationJob["result"];
  return {
    id: row.id, kind: row.kind, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at, input: safeInput,
    ...(row.upstream_task_id ? { upstreamTaskId: row.upstream_task_id } : {}),
    ...(row.request_id ? { requestId: row.request_id } : {}),
    ...(row.error ? { error: parse(row.error) as TranslationError } : {}),
    estimatedCostUsd: estimateCost(row.kind, row.status, safeInput, result),
    request: (parse(row.request) as RecordedAidgeRequest | undefined) ?? null,
    ...(result ? { result } : {}),
  };
}

export function insertTranslationJob(ctx: AppContext, id: string, kind: TranslationKind, input: Record<string, unknown>, request: RecordedAidgeRequest): TranslationJob {
  const now = nowIso();
  ctx.db
    .query("INSERT INTO translation_jobs (id, kind, status, input, request, created_at, updated_at) VALUES (?, ?, 'running', ?, ?, ?, ?)")
    .run(id, kind, JSON.stringify(input), JSON.stringify(request), now, now);
  return getTranslationJob(ctx, id);
}

/** Applies a partial update; silently ignores jobs deleted meanwhile. */
export function updateTranslationJob(ctx: AppContext, id: string, patch: TranslationJobPatch): void {
  const sets: string[] = ["updated_at = ?"];
  const values: Array<string | null> = [nowIso()];
  if (patch.status) (sets.push("status = ?"), values.push(patch.status));
  if (patch.result) (sets.push("result = ?"), values.push(JSON.stringify(patch.result)));
  if (patch.error) (sets.push("error = ?"), values.push(JSON.stringify(patch.error)));
  if (patch.upstreamTaskId) (sets.push("upstream_task_id = ?"), values.push(patch.upstreamTaskId));
  if (patch.requestId) (sets.push("request_id = ?"), values.push(patch.requestId));
  ctx.db.query(`UPDATE translation_jobs SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
}

export function findTranslationJob(ctx: AppContext, id: string): TranslationJob | null {
  const row = ctx.db.query<JobRow, [string]>("SELECT * FROM translation_jobs WHERE id = ?").get(id);
  return row ? toJob(row) : null;
}

export function getTranslationJob(ctx: AppContext, id: string): TranslationJob {
  const job = findTranslationJob(ctx, id);
  if (!job) throw new HttpError(404, "Translation job not found");
  return job;
}

/** Newest first, optionally filtered by kind. */
export function listTranslationJobs(ctx: AppContext, kind?: TranslationKind): TranslationJob[] {
  const rows = kind
    ? ctx.db.query<JobRow, [string]>("SELECT * FROM translation_jobs WHERE kind = ? ORDER BY created_at DESC, rowid DESC").all(kind)
    : ctx.db.query<JobRow, []>("SELECT * FROM translation_jobs ORDER BY created_at DESC, rowid DESC").all();
  return rows.map(toJob);
}

export function runningTranslationJobs(ctx: AppContext): TranslationJob[] {
  return ctx.db.query<JobRow, []>("SELECT * FROM translation_jobs WHERE status = 'running'").all().map(toJob);
}

export function deleteTranslationJobRow(ctx: AppContext, id: string): boolean {
  return ctx.db.query("DELETE FROM translation_jobs WHERE id = ?").run(id).changes > 0;
}
