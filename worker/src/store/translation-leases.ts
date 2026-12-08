/**
 * Translation-job leases and recovery: one executor per job via a conditional D1 update.
 * The winner gets a random owner token; release and fenced updates must present it, so an
 * executor whose lease expired can neither free a newer holder's lease nor overwrite its
 * result. The first-submit claim and interrupted marker mirror the runs recovery pattern.
 */
import { run, nowIso } from "../lib/d1.ts";
import type { WorkerContext } from "../context.ts";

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

/**
 * Atomic first-submit claim for a video job: the executor that flips last_poll_at from NULL
 * owns the one paid submit. A running video job with last_poll_at set but no upstream task id
 * belongs to a submitter that was cut off; it is recovered as interrupted, never resubmitted.
 */
export async function claimVideoSubmitAttempt(ctx: WorkerContext, id: string, leaseToken: string): Promise<boolean> {
  const res = await run(ctx.db,
    "UPDATE translation_jobs SET last_poll_at = ? WHERE id = ? AND lease_token = ? AND status = 'running' AND upstream_task_id IS NULL AND last_poll_at IS NULL",
    nowIso(), id, leaseToken);
  return (res.meta.changes ?? 0) > 0;
}

export const TRANSLATION_INTERRUPTED_MESSAGE = "Interrupted before completion (the request was cut off or the server restarted). Start a new translation to retry.";

/**
 * Marks a cut-off pre-submit video job interrupted. Content CAS on status + upstream task id
 * + lease token: a job that gained a TaskId or left 'running' since the read is never clobbered.
 */
export async function markTranslationJobInterrupted(ctx: WorkerContext, id: string, leaseToken: string): Promise<boolean> {
  const res = await run(ctx.db,
    "UPDATE translation_jobs SET status = 'error', error = ?, updated_at = ? WHERE id = ? AND lease_token = ? AND status = 'running' AND upstream_task_id IS NULL",
    JSON.stringify({ code: "Interrupted", message: TRANSLATION_INTERRUPTED_MESSAGE }), nowIso(), id, leaseToken);
  return (res.meta.changes ?? 0) > 0;
}
