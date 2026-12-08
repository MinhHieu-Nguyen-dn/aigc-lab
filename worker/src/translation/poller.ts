/**
 * Cron + poll-on-read helpers over the step engine. pollDueTranslationJobs advances due
 * running jobs oldest-first: quick task queries only by default; the cron passes
 * {downloads:true} so finished video media is also copied into R2. pollVideoJobOnRead is the
 * cheap waitUntil hook behind GET /api/translations/:id (running video jobs, poll >20s old).
 */
import type { WorkerContext } from "../context.ts";
import { dueTranslationJobs, isVideoJobPollDue } from "../store/translations.ts";
import { advanceTranslationJob } from "./engine.ts";
import type { SubrequestBudget } from "../lib/subrequest-budget.ts";

export const POLL_STALE_MS = 20_000;

/** Returns how many due jobs were visited. Failures are logged; the next tick retries. */
export async function pollDueTranslationJobs(ctx: WorkerContext, limit: number, opts: { downloads?: boolean; budget?: SubrequestBudget } = {}): Promise<number> {
  const rows = await dueTranslationJobs(ctx, limit, POLL_STALE_MS);
  for (const row of rows) {
    try {
      await advanceTranslationJob(ctx, row.id, { downloads: opts.downloads ?? false, budget: opts.budget });
    } catch (err) {
      console.error(`translation poll ${row.id}: ${(err as Error)?.message ?? String(err)}`);
    }
  }
  return rows.length;
}

/** Quick query for one running video job when its last poll is stale; never downloads. */
export async function pollVideoJobOnRead(ctx: WorkerContext, id: string): Promise<void> {
  if (await isVideoJobPollDue(ctx, id, POLL_STALE_MS)) {
    await advanceTranslationJob(ctx, id, { downloads: false });
  }
}
