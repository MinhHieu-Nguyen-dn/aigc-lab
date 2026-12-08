/**
 * Translation-job leases: one executor per job via a conditional D1 update. The winner gets
 * a random owner token; release and fenced updates must present it, so an executor whose
 * lease expired can neither free a newer holder's lease nor overwrite its result.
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
