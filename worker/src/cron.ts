/**
 * Every-minute scheduled tick: poll submitted video tasks, submit pending video results
 * and advance pending image results while no browser is driving steps. Bounded per tick
 * to stay inside the Free plan's CPU and subrequest budgets. Translation jobs are wired
 * here alongside runs.
 */
import type { WorkerContext } from "./context.ts";
import { advanceRunningRuns } from "./runs/advance.ts";
import { pollDueTranslationJobs } from "./translation/poller.ts";

export async function cronTick(ctx: WorkerContext): Promise<void> {
  await advanceRunningRuns(ctx);
  await pollDueTranslationJobs(ctx, 5, { downloads: true });
}
