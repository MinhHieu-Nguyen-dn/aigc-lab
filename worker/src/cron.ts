/**
 * Every-minute scheduled tick: poll submitted video tasks, submit pending video results
 * and advance pending image results while no browser is driving steps. One shared external
 * subrequest budget bounds the whole tick (Free plan: 50 per invocation, margin kept), and
 * interrupted executions are recovered. Translation jobs are wired here alongside runs.
 */
import type { WorkerContext } from "./context.ts";
import { CRON_EXTERNAL_BUDGET, SubrequestBudget } from "./lib/subrequest-budget.ts";
import { advanceRunningRuns } from "./runs/advance.ts";
import { pollDueTranslationJobs } from "./translation/poller.ts";

export async function cronTick(ctx: WorkerContext): Promise<void> {
  const budget = new SubrequestBudget(CRON_EXTERNAL_BUDGET);
  await advanceRunningRuns(ctx, budget);
  await pollDueTranslationJobs(ctx, 5, { downloads: true, budget });
}
