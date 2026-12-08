/**
 * Step driver shared by the client step endpoint, poll-on-read and the cron tick.
 * A D1 lease (with an owner token) guarantees one executor per result; a step performs ONE
 * unit of work (one image generation, one video submit or one video poll) and returns the
 * run. Running results whose lease expired without an upstream task id are recovered as
 * interrupted. The cron visits least-recently-touched runs first so old runs cannot starve.
 */
import type { ModelResult, RunInputs, RunJson } from "../../../src/server/run-store.ts";
import type { VideoInputRef } from "../../../src/server/video-payload-builder.ts";
import { all, first } from "../lib/d1.ts";
import type { SubrequestBudget } from "../lib/subrequest-budget.ts";
import { getVideoCatalog } from "../store/catalog.ts";
import type { WorkerContext } from "../context.ts";
import { acquireResultLease, findRunResult, getRun, markResultInterrupted, releaseResultLease, unfinishedResults } from "../store/runs.ts";
import { executeImageResult } from "./image-step.ts";
import { executeVideoResult, isSubmitDue } from "./video-step.ts";

const POLL_DUE_MS = 10_000;
/** Leases cover the whole unit of work so a live executor is never stolen from. */
const IMAGE_LEASE_MS = 600_000;   // slow synchronous generations (high-res, n=4)
const VIDEO_LEASE_MS = 660_000;   // ref uploads + submit, or poll + 5-minute download

const isDue = (lastPoll: string | null | undefined, ms: number): boolean =>
  !lastPoll || Date.now() - Date.parse(lastPoll) > ms;

async function executeOne(ctx: WorkerContext, runId: string, result: ModelResult, leaseToken: string): Promise<void> {
  if (result.mode) await executeVideoResult(ctx, runId, result.modelKey, leaseToken);
  else await executeImageResult(ctx, runId, result.modelKey, leaseToken);
}

/** Client-driven step: lease the first executable result, run one unit, return the run. */
export async function stepRun(ctx: WorkerContext, runId: string): Promise<RunJson> {
  await getRun(ctx, runId); // 404 when missing
  for (const result of await unfinishedResults(ctx, runId)) {
    if (result.status === "pending" && !isSubmitDue(result)) continue;
    if (result.status === "running" && result.upstreamTaskId) {
      const meta = await first<{ last_poll_at: string | null }>(ctx.db, "SELECT last_poll_at FROM run_results WHERE run_id = ? AND model_key = ?", runId, result.modelKey);
      if (!isDue(meta?.last_poll_at, POLL_DUE_MS)) continue;
    }
    const leaseToken = await acquireResultLease(ctx, runId, result.modelKey, result.mode ? VIDEO_LEASE_MS : IMAGE_LEASE_MS);
    if (!leaseToken) continue;
    try {
      await executeOne(ctx, runId, result, leaseToken);
    } finally {
      await releaseResultLease(ctx, runId, result.modelKey, leaseToken);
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
      const leaseToken = await acquireResultLease(ctx, runId, row.model_key, VIDEO_LEASE_MS);
      if (!leaseToken) continue;
      polled++;
      try {
        await executeVideoResult(ctx, runId, row.model_key, leaseToken);
      } finally {
        await releaseResultLease(ctx, runId, row.model_key, leaseToken);
      }
    }
  })().catch(() => undefined));
}

/** Worst-case external fetches of one video submit: create + (policy + one upload per OSS ref). */
function submitCost(family: string | undefined, inputs: RunInputs): number {
  const refs = (inputs.refs ?? []) as unknown as VideoInputRef[];
  const ossRefs = refs.filter((r) => !(family === "wan" && r.media === "image")).length;
  return 1 + (ossRefs ? 1 + ossRefs : 0);
}

/**
 * Cron tick: advance unfinished runs while no client is driving them. Work-unit caps AND a
 * shared external-subrequest budget bound the tick; each unit is charged its worst-case
 * fetch count before it starts, so the invocation is never cut off mid-submit by the cap.
 */
export async function advanceRunningRuns(ctx: WorkerContext, budget?: SubrequestBudget): Promise<void> {
  // Least-recently-touched first (round-robin): a backlog of old runs cannot starve new ones.
  const runs = await all<{ id: string; inputs: string }>(ctx.db,
    `SELECT r.id, r.inputs FROM runs r WHERE r.status = 'running'
     ORDER BY COALESCE((SELECT MAX(rr.last_poll_at) FROM run_results rr WHERE rr.run_id = r.id), r.created_at) ASC
     LIMIT 50`);
  const videoModels = (await getVideoCatalog(ctx)).models;
  let polls = 0, submits = 0, images = 0, recovered = 0;
  for (const { id, inputs: inputsJson } of runs) {
    const inputs = JSON.parse(inputsJson) as RunInputs;
    const rows = await all<{ model_key: string; data: string; last_poll_at: string | null }>(
      ctx.db, "SELECT model_key, data, last_poll_at FROM run_results WHERE run_id = ? ORDER BY idx ASC", id);
    for (const row of rows) {
      const result = JSON.parse(row.data) as ModelResult;
      const video = !!result.mode;
      if (result.status === "running" && !result.upstreamTaskId && recovered < 20) {
        // Interrupted executor: lease expired with no upstream task id. D1-only recovery.
        const leaseToken = await acquireResultLease(ctx, id, row.model_key);
        if (!leaseToken) continue;
        recovered++;
        try {
          // Re-read under the lease: a client step may have finished (or persisted a task
          // id) since the snapshot above. Only a still-running, task-id-less row is dead.
          const fresh = await findRunResult(ctx, id, row.model_key);
          if (fresh && fresh.result.status === "running" && !fresh.result.upstreamTaskId) {
            await markResultInterrupted(ctx, id, fresh.result, leaseToken);
          }
        } finally { await releaseResultLease(ctx, id, row.model_key, leaseToken); }
      } else if (result.status === "running" && result.upstreamTaskId && video && polls < 10 && isDue(row.last_poll_at, 45_000)) {
        if (budget && !budget.consume(2)) continue; // query + possible download
        const leaseToken = await acquireResultLease(ctx, id, row.model_key, VIDEO_LEASE_MS);
        if (!leaseToken) continue;
        polls++;
        try { await executeVideoResult(ctx, id, row.model_key, leaseToken); } finally { await releaseResultLease(ctx, id, row.model_key, leaseToken); }
      } else if (result.status === "pending" && video && submits < 3 && isSubmitDue(result)) {
        const family = videoModels.find((m) => m.key === row.model_key)?.family;
        if (budget && !budget.consume(submitCost(family, inputs))) continue;
        const leaseToken = await acquireResultLease(ctx, id, row.model_key, VIDEO_LEASE_MS);
        if (!leaseToken) continue;
        submits++;
        try { await executeVideoResult(ctx, id, row.model_key, leaseToken); } finally { await releaseResultLease(ctx, id, row.model_key, leaseToken); }
      } else if (result.status === "pending" && !video && images < 2) {
        if (budget && !budget.consume(1 + Math.max(1, inputs.n ?? 1))) continue; // call + downloads
        const leaseToken = await acquireResultLease(ctx, id, row.model_key, IMAGE_LEASE_MS);
        if (!leaseToken) continue;
        images++;
        try { await executeImageResult(ctx, id, row.model_key, leaseToken); } finally { await releaseResultLease(ctx, id, row.model_key, leaseToken); }
      }
    }
  }
}
