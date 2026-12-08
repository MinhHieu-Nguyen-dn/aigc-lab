/**
 * Shared helpers for background translation work: tracking promises in `ctx.pendingRuns`
 * (awaited by app stop and tests) and marking a job as failed.
 */
import type { AppContext } from "./app-context.ts";
import { updateTranslationJob, type TranslationError } from "./translation-job-store.ts";

/** Runs `work` in the background; failures are logged (without secrets) and the job is marked as error. */
export function trackBackground(ctx: AppContext, jobId: string, work: () => Promise<void>): void {
  const done: Promise<void> = work()
    .catch((err) => {
      const message = (err as Error)?.message ?? String(err);
      console.error(`translation ${jobId}: ${message}`);
      try {
        failTranslationJob(ctx, jobId, { code: "InternalError", message: `Failed to process the job: ${message}` });
      } catch {
        // The DB may already be closed during shutdown; the job is recovered on next start.
      }
    })
    .finally(() => ctx.pendingRuns.delete(done));
  ctx.pendingRuns.add(done);
}

export function failTranslationJob(ctx: AppContext, jobId: string, error: TranslationError, requestId?: string): void {
  updateTranslationJob(ctx, jobId, { status: "error", error, requestId });
}
