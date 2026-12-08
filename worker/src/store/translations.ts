/**
 * D1 port of src/server/translation-job-store.ts: one row per image/video translation job with
 * JSON columns for input, result, error and the recorded request (key hidden). estimatedCostUsd
 * is derived on read. The lease columns (lease_until / last_poll_at) let client steps,
 * poll-on-read and the cron trigger advance a job exactly once.
 */
import type { RecordedAidgeRequest } from "../../../src/server/aidge-request-builder.ts";
import { HttpError, isRecord } from "../lib/http.ts";
import { all, first, run, nowIso } from "../lib/d1.ts";
import type { WorkerContext } from "../context.ts";

// Shapes mirror src/server/translation-job-store.ts exactly (defined locally: importing that
// module, even type-only, pulls its bun:sqlite call chains into the Worker type program).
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

interface JobRow {
  id: string; kind: TranslationKind; status: TranslationStatus; input: string; result: string | null; error: string | null;
  upstream_task_id: string | null; request_id: string | null; request: string | null; created_at: string; updated_at: string;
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

export async function insertTranslationJob(ctx: WorkerContext, id: string, kind: TranslationKind, input: Record<string, unknown>, request: RecordedAidgeRequest): Promise<TranslationJob> {
  const now = nowIso();
  await run(ctx.db,
    "INSERT INTO translation_jobs (id, kind, status, input, request, created_at, updated_at) VALUES (?, ?, 'running', ?, ?, ?, ?)",
    id, kind, JSON.stringify(input), JSON.stringify(request), now, now);
  return getTranslationJob(ctx, id);
}

/**
 * Applies a partial update; silently ignores jobs deleted meanwhile. With a lease token the
 * write is fenced: an executor whose lease was stolen cannot overwrite the newer holder.
 */
export async function updateTranslationJob(ctx: WorkerContext, id: string, patch: TranslationJobPatch, leaseToken?: string): Promise<void> {
  const sets: string[] = ["updated_at = ?"];
  const values: Array<string | null> = [nowIso()];
  if (patch.status) (sets.push("status = ?"), values.push(patch.status));
  if (patch.result) (sets.push("result = ?"), values.push(JSON.stringify(patch.result)));
  if (patch.error) (sets.push("error = ?"), values.push(JSON.stringify(patch.error)));
  if (patch.upstreamTaskId) (sets.push("upstream_task_id = ?"), values.push(patch.upstreamTaskId));
  if (patch.requestId) (sets.push("request_id = ?"), values.push(patch.requestId));
  if (leaseToken) {
    await run(ctx.db, `UPDATE translation_jobs SET ${sets.join(", ")} WHERE id = ? AND lease_token = ?`, ...values, id, leaseToken);
  } else {
    await run(ctx.db, `UPDATE translation_jobs SET ${sets.join(", ")} WHERE id = ?`, ...values, id);
  }
}

export async function findTranslationJob(ctx: WorkerContext, id: string): Promise<TranslationJob | null> {
  const row = await first<JobRow>(ctx.db, "SELECT * FROM translation_jobs WHERE id = ?", id);
  return row ? toJob(row) : null;
}

export async function getTranslationJob(ctx: WorkerContext, id: string): Promise<TranslationJob> {
  const job = await findTranslationJob(ctx, id);
  if (!job) throw new HttpError(404, "Translation job not found");
  return job;
}

/** Newest first, optionally filtered by kind. */
export async function listTranslationJobs(ctx: WorkerContext, kind?: TranslationKind): Promise<TranslationJob[]> {
  const rows = kind
    ? await all<JobRow>(ctx.db, "SELECT * FROM translation_jobs WHERE kind = ? ORDER BY created_at DESC, rowid DESC", kind)
    : await all<JobRow>(ctx.db, "SELECT * FROM translation_jobs ORDER BY created_at DESC, rowid DESC");
  return rows.map(toJob);
}

export async function deleteTranslationJobRow(ctx: WorkerContext, id: string): Promise<boolean> {
  const res = await run(ctx.db, "DELETE FROM translation_jobs WHERE id = ?", id);
  return (res.meta.changes ?? 0) > 0;
}

export const failTranslationJob = (ctx: WorkerContext, id: string, error: TranslationError, requestId?: string, leaseToken?: string): Promise<void> =>
  updateTranslationJob(ctx, id, { status: "error", error, requestId }, leaseToken);

/**
 * One worker at a time per job: a conditional update wins the lease or loses it. The winner
 * gets a random owner token; release and fenced updates must present that token.
 */
export async function acquireJobLease(ctx: WorkerContext, id: string, leaseMs = 660_000): Promise<string | null> {
  const token = crypto.randomUUID();
  const now = Date.now();
  const res = await run(ctx.db,
    "UPDATE translation_jobs SET lease_until = ?, lease_token = ? WHERE id = ? AND (lease_until IS NULL OR lease_until < ?)",
    new Date(now + leaseMs).toISOString(), token, id, new Date(now).toISOString());
  return (res.meta.changes ?? 0) > 0 ? token : null;
}

/** Only the holder releases: an expired executor must not free a newer holder's lease. */
export const releaseJobLease = (ctx: WorkerContext, id: string, leaseToken: string): Promise<D1Result> =>
  run(ctx.db, "UPDATE translation_jobs SET lease_until = NULL, lease_token = NULL WHERE id = ? AND lease_token = ?", id, leaseToken);

export const touchJobPoll = (ctx: WorkerContext, id: string): Promise<D1Result> =>
  run(ctx.db, "UPDATE translation_jobs SET last_poll_at = ? WHERE id = ?", nowIso(), id);

/** Running jobs a cron tick may advance: lease free and not polled within staleMs, oldest first. */
export async function dueTranslationJobs(ctx: WorkerContext, limit: number, staleMs: number): Promise<Array<{ id: string }>> {
  const now = Date.now();
  return all<{ id: string }>(ctx.db,
    `SELECT id FROM translation_jobs WHERE status = 'running' AND (kind = 'image' OR upstream_task_id IS NOT NULL)
     AND (lease_until IS NULL OR lease_until < ?) AND (last_poll_at IS NULL OR last_poll_at < ?)
     ORDER BY created_at ASC LIMIT ?`,
    new Date(now).toISOString(), new Date(now - staleMs).toISOString(), limit);
}

/** True when a running video job with a TaskId may be quick-polled (lease free, poll stale). */
export async function isVideoJobPollDue(ctx: WorkerContext, id: string, staleMs: number): Promise<boolean> {
  const now = Date.now();
  return !!(await first(ctx.db,
    `SELECT 1 FROM translation_jobs WHERE id = ? AND status = 'running' AND kind = 'video' AND upstream_task_id IS NOT NULL
     AND (lease_until IS NULL OR lease_until < ?) AND (last_poll_at IS NULL OR last_poll_at < ?)`,
    id, new Date(now).toISOString(), new Date(now - staleMs).toISOString()));
}
