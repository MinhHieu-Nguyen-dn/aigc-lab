/**
 * Step driver shared by the client step endpoint, poll-on-read and the cron tick.
 * A D1 lease guarantees one executor per result; a step performs ONE unit of work
 * (one image generation, one video submit or one video poll) and returns the run.
 */
import type { ModelResult, RunJson } from "../../../src/server/run-store.ts";
import { all, first } from "../lib/d1.ts";
import type { WorkerContext } from "../context.ts";
import { acquireResultLease, getRun, releaseResultLease, unfinishedResults } from "../store/runs.ts";
import { executeImageResult } from "./image-step.ts";
import { executeVideoResult } from "./video-step.ts";

const POLL_DUE_MS = 10_000;

const isDue = (lastPoll: string | null | undefined, ms: number): boolean =>
  !lastPoll || Date.now() - Date.parse(lastPoll) > ms;

async function executeOne(ctx: WorkerContext, runId: string, result: ModelResult): Promise<void> {
  if (result.mode) await executeVideoResult(ctx, runId, result.modelKey);
  else await executeImageResult(ctx, runId, result.modelKey);
}

/** Client-driven step: lease the first executable result, run one unit, return the run. */
export async function stepRun(ctx: WorkerContext, runId: string): Promise<RunJson> {
  await getRun(ctx, runId); // 404 when missing
  for (const result of await unfinishedResults(ctx, runId)) {
    if (result.status === "running") {
      const meta = await first<{ last_poll_at: string | null }>(ctx.db, "SELECT last_poll_at FROM run_results WHERE run_id = ? AND model_key = ?", runId, result.modelKey);
      if (!isDue(meta?.last_poll_at, POLL_DUE_MS)) continue;
    }
    if (!(await acquireResultLease(ctx, runId, result.modelKey))) continue;
    try {
      await executeOne(ctx, runId, result);
    } finally {
      await releaseResultLease(ctx, runId, result.modelKey);
    }
    break;
  }
  return getRun(ctx, runId);
}

/** Poll-on-read: quick video task queries in the background of a GET (<=30s waitUntil). */
export function pollRunInBackground(ctx: WorkerContext, runId: string): void {
  ctx.waitUntil((async () => {
    const rows = await all<{ model_key: string; data: string; last_poll_at: string | null }>(
      ctx.db, "SELECT model_key, data, last_poll_at FROM run_results WHERE run_id = ? ORDER BY idx ASC", runId);
    let polled = 0;
    for (const row of rows) {
      const result = JSON.parse(row.data) as ModelResult;
      if (result.status !== "running" || !result.upstreamTaskId || !isDue(row.last_poll_at, 20_000) || polled >= 4) continue;
      if (!(await acquireResultLease(ctx, runId, row.model_key))) continue;
      polled++;
      try {
        await executeVideoResult(ctx, runId, row.model_key);
      } finally {
        await releaseResultLease(ctx, runId, row.model_key);
      }
    }
  })().catch(() => undefined));
}

/** Cron tick: advance unfinished runs while no client is driving them (bounded per tick). */
export async function advanceRunningRuns(ctx: WorkerContext): Promise<void> {
  const runs = await all<{ id: string }>(ctx.db, "SELECT id FROM runs WHERE status = 'running' ORDER BY created_at ASC LIMIT 50");
  let polls = 0, submits = 0, images = 0;
  for (const { id } of runs) {
    const rows = await all<{ model_key: string; data: string; last_poll_at: string | null }>(
      ctx.db, "SELECT model_key, data, last_poll_at FROM run_results WHERE run_id = ? ORDER BY idx ASC", id);
    for (const row of rows) {
      const result = JSON.parse(row.data) as ModelResult;
      const video = !!result.mode;
      if (result.status === "running" && result.upstreamTaskId && video && polls < 10 && isDue(row.last_poll_at, 45_000)) {
        if (!(await acquireResultLease(ctx, id, row.model_key))) continue;
        polls++;
        try { await executeVideoResult(ctx, id, row.model_key); } finally { await releaseResultLease(ctx, id, row.model_key); }
      } else if (result.status === "pending" && video && submits < 3) {
        if (!(await acquireResultLease(ctx, id, row.model_key))) continue;
        submits++;
        try { await executeVideoResult(ctx, id, row.model_key); } finally { await releaseResultLease(ctx, id, row.model_key); }
      } else if (result.status === "pending" && !video && images < 2) {
        if (!(await acquireResultLease(ctx, id, row.model_key))) continue;
        images++;
        try { await executeImageResult(ctx, id, row.model_key); } finally { await releaseResultLease(ctx, id, row.model_key); }
      }
    }
  }
}
