/**
 * Runs and per-model results in D1 (async port of src/server/run-store.ts), plus the lease
 * columns that let client steps, poll-on-read and the cron trigger advance a result exactly
 * once. On read, video items whose R2 object expired are flagged so the UI shows a placeholder.
 */
import type { ModelResult, RunInputs, RunJson } from "../../../src/server/run-store.ts";
import { HttpError } from "../lib/http.ts";
import { all, first, run, batch, nowIso } from "../lib/d1.ts";
import { assetKey } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";
import { ratingsForRun } from "./ratings.ts";

interface RunRow { id: string; task_id: string; created_at: string; status: "running" | "done"; inputs: string }

export async function insertRun(ctx: WorkerContext, id: string, taskId: string, inputs: RunInputs, results: ModelResult[], status: RunJson["status"]): Promise<void> {
  await batch(ctx.db, [
    ctx.db.prepare("INSERT INTO runs (id, task_id, created_at, status, inputs) VALUES (?, ?, ?, ?, ?)").bind(id, taskId, nowIso(), status, JSON.stringify(inputs)),
    ...results.map((r, i) => ctx.db.prepare("INSERT INTO run_results (run_id, model_key, idx, data) VALUES (?, ?, ?, ?)").bind(id, r.modelKey, i, JSON.stringify(r))),
  ]);
}

/** Ratings and expired flags are read-time merges and must never be persisted. */
function storedResult(result: ModelResult): ModelResult {
  return {
    ...result,
    images: result.images.map(({ rating: _r, expired: _e, ...image }) => image),
    ...(result.videos ? { videos: result.videos.map(({ rating: _r, expired: _e, ...video }) => video) } : {}),
  };
}

/**
 * With a lease token the write is a compare-and-set: an executor whose lease was stolen
 * cannot overwrite the newer holder's result. Returns false when the write was fenced out.
 */
export async function saveResult(ctx: WorkerContext, runId: string, result: ModelResult, leaseToken?: string): Promise<boolean> {
  const stored = storedResult(result);
  const res = leaseToken
    ? await run(ctx.db, "UPDATE run_results SET data = ? WHERE run_id = ? AND model_key = ? AND lease_token = ?", JSON.stringify(stored), runId, result.modelKey, leaseToken)
    : await run(ctx.db, "UPDATE run_results SET data = ? WHERE run_id = ? AND model_key = ?", JSON.stringify(stored), runId, result.modelKey);
  return (res.meta.changes ?? 0) > 0;
}

/**
 * Swaps in the speed-restored video. The write only applies while the result still waits for it, so
 * of two browsers restoring the same result exactly one wins. Returns false for the other.
 */
export async function commitRestoredVideo(ctx: WorkerContext, runId: string, restored: ModelResult): Promise<boolean> {
  const res = await run(ctx.db,
    "UPDATE run_results SET data = ? WHERE run_id = ? AND model_key = ? AND json_extract(data, '$.videos[0].restore.factor') IS NOT NULL",
    JSON.stringify(storedResult(restored)), runId, restored.modelKey);
  return (res.meta.changes ?? 0) > 0;
}

export async function runExists(ctx: WorkerContext, runId: string): Promise<boolean> {
  return !!(await first(ctx.db, "SELECT 1 FROM runs WHERE id = ?", runId));
}

export const markRunDone = (ctx: WorkerContext, runId: string): Promise<D1Result> =>
  run(ctx.db, "UPDATE runs SET status = 'done' WHERE id = ?", runId);

async function assemble(ctx: WorkerContext, row: RunRow): Promise<RunJson> {
  const results = (await all<{ data: string }>(ctx.db, "SELECT data FROM run_results WHERE run_id = ? ORDER BY idx ASC", row.id))
    .map((r) => JSON.parse(r.data) as ModelResult);
  const ratings = await ratingsForRun(ctx, row.id);
  for (const result of results) {
    delete result.modelSpec; // internal to the step driver
    for (const [i, image] of result.images.entries()) {
      const rating = ratings.get(`${result.modelKey}#${i}`);
      if (rating) image.rating = rating;
    }
    for (const [i, video] of (result.videos ?? []).entries()) {
      const rating = ratings.get(`${result.modelKey}#${i}`);
      if (rating) video.rating = rating;
      // Expired R2 objects (72h lifecycle) get a clean flag instead of a broken player.
      if (result.status === "ok" && video.url.startsWith("/files/")) {
        const rel = decodeURIComponent(video.url.slice("/files/".length));
        if (!(await ctx.media.head(assetKey(rel)))) video.expired = true;
      }
    }
  }
  const inputs = JSON.parse(row.inputs) as RunInputs;
  return { id: row.id, taskId: row.task_id, createdAt: row.created_at, status: row.status, kind: inputs.mode ? "video" : "image", inputs, results };
}

export async function getRun(ctx: WorkerContext, runId: string): Promise<RunJson> {
  const row = await first<RunRow>(ctx.db, "SELECT * FROM runs WHERE id = ?", runId);
  if (!row) throw new HttpError(404, "Run not found");
  return assemble(ctx, row);
}

export async function listRuns(ctx: WorkerContext, taskId: string): Promise<RunJson[]> {
  const rows = await all<RunRow>(ctx.db, "SELECT * FROM runs WHERE task_id = ? ORDER BY created_at DESC, rowid DESC", taskId);
  return Promise.all(rows.map((row) => assemble(ctx, row)));
}

/** Closes the run once no result is pending or running any more. */
export async function markRunDoneIfFinished(ctx: WorkerContext, runId: string): Promise<void> {
  const rows = await all<{ data: string }>(ctx.db, "SELECT data FROM run_results WHERE run_id = ?", runId);
  const unfinished = rows.some((r) => {
    const status = (JSON.parse(r.data) as ModelResult).status;
    return status === "pending" || status === "running";
  });
  if (!unfinished) await markRunDone(ctx, runId);
}

export interface FoundResult { result: ModelResult; inputs: RunInputs; taskId: string; projectId: string }

export async function findRunResult(ctx: WorkerContext, runId: string, modelKey: string): Promise<FoundResult | null> {
  const row = await first<{ data: string; inputs: string; task_id: string; project_id: string }>(ctx.db,
    `SELECT rr.data, r.inputs, r.task_id, t.project_id FROM run_results rr JOIN runs r ON r.id = rr.run_id
     JOIN tasks t ON t.id = r.task_id WHERE rr.run_id = ? AND rr.model_key = ?`, runId, modelKey);
  if (!row) return null;
  return { result: JSON.parse(row.data) as ModelResult, inputs: JSON.parse(row.inputs) as RunInputs, taskId: row.task_id, projectId: row.project_id };
}

/**
 * One worker at a time per result: a conditional update wins the lease or loses it. The
 * winner gets a random owner token; release and fenced commits must present that token.
 */
export async function acquireResultLease(ctx: WorkerContext, runId: string, modelKey: string, leaseMs = 180_000): Promise<string | null> {
  const token = crypto.randomUUID();
  const now = Date.now();
  const res = await run(ctx.db,
    "UPDATE run_results SET lease_until = ?, lease_token = ? WHERE run_id = ? AND model_key = ? AND (lease_until IS NULL OR lease_until < ?)",
    new Date(now + leaseMs).toISOString(), token, runId, modelKey, new Date(now).toISOString());
  return (res.meta.changes ?? 0) > 0 ? token : null;
}

/** Only the holder releases: an expired executor must not free a newer holder's lease. */
export const releaseResultLease = (ctx: WorkerContext, runId: string, modelKey: string, leaseToken: string): Promise<D1Result> =>
  run(ctx.db, "UPDATE run_results SET lease_until = NULL, lease_token = NULL WHERE run_id = ? AND model_key = ? AND lease_token = ?", runId, modelKey, leaseToken);

export const INTERRUPTED_ERROR = "Interrupted before completion (the request was cut off or the server restarted). Run again to retry.";

/**
 * A running result whose lease expired without an upstream task id belongs to a dead
 * executor (disconnect, CPU kill, restart). It is marked interrupted — never resubmitted,
 * so a lost response can never cause a duplicate paid call. The write is a content CAS on
 * status + upstream task id + lease token: a row that finished or gained a task id since
 * the caller's read (e.g. a client step completing while cron held a stale snapshot) is
 * never clobbered. Returns false when the row no longer matches.
 */
export async function markResultInterrupted(ctx: WorkerContext, runId: string, result: ModelResult, leaseToken: string): Promise<boolean> {
  const res = await run(ctx.db,
    `UPDATE run_results SET data = ? WHERE run_id = ? AND model_key = ? AND lease_token = ?
     AND json_extract(data, '$.status') = 'running' AND json_extract(data, '$.upstreamTaskId') IS NULL`,
    JSON.stringify(storedResult({ ...result, status: "error", error: INTERRUPTED_ERROR })), runId, result.modelKey, leaseToken);
  const changed = (res.meta.changes ?? 0) > 0;
  if (changed) await markRunDoneIfFinished(ctx, runId);
  return changed;
}

/**
 * Atomic pending -> running claim for a video submit, gated on the family's running count
 * in the SAME statement (D1 serializes writers), so two executors cannot both pass the
 * concurrency check. In-flight submits count too: the slot is taken before the paid call.
 */
export async function claimVideoSubmit(ctx: WorkerContext, runId: string, modelKey: string, familyKeys: string[], limit: number, leaseToken: string): Promise<boolean> {
  if (!familyKeys.length) return false;
  const res = await run(ctx.db,
    `UPDATE run_results SET data = json_set(data, '$.status', 'running')
     WHERE run_id = ? AND model_key = ? AND lease_token = ? AND json_extract(data, '$.status') = 'pending'
     AND (SELECT COUNT(*) FROM run_results WHERE json_extract(data, '$.status') = 'running'
          AND model_key IN (${familyKeys.map(() => "?").join(",")})) < ?`,
    runId, modelKey, leaseToken, ...familyKeys, limit);
  return (res.meta.changes ?? 0) > 0;
}

export const touchResultPoll = (ctx: WorkerContext, runId: string, modelKey: string): Promise<D1Result> =>
  run(ctx.db, "UPDATE run_results SET last_poll_at = ? WHERE run_id = ? AND model_key = ?", nowIso(), runId, modelKey);

/** Unfinished results of a run, in display order (step driver picks the first leaseable one). */
export async function unfinishedResults(ctx: WorkerContext, runId: string): Promise<ModelResult[]> {
  const rows = await all<{ data: string }>(ctx.db, "SELECT data FROM run_results WHERE run_id = ? ORDER BY idx ASC", runId);
  return rows.map((r) => JSON.parse(r.data) as ModelResult).filter((r) => r.status === "pending" || r.status === "running");
}
