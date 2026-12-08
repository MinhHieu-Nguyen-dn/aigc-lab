/**
 * Translation use-cases for the Worker: create/delete jobs and advanceTranslationJob, which
 * performs ONE unit of work under a D1 lease (image: the sync Aidge call + image copies;
 * video: submit, or one query + optional downloads). Client steps, cron and poll-on-read all
 * go through it, so a job is never executed twice concurrently. Credentials are Worker secrets.
 */
import { buildAidgeRequest } from "../../../src/server/aidge-request-builder.ts";
import { resolveTranslationModel } from "../../../src/server/translation-catalog-store.ts";
import { getTranslationCatalog } from "../store/catalog.ts";
import { parseImageTranslationBody, parseVideoTranslationBody } from "../../../src/server/translation-input-validation.ts";
import { HttpError } from "../lib/http.ts";
import { newId } from "../lib/d1.ts";
import { assetKey, deletePrefix } from "../lib/r2.ts";
import { aidgeAuth, type WorkerContext } from "../context.ts";
import {
  deleteTranslationJobRow, failTranslationJob, getTranslationJob, insertTranslationJob,
  type TranslationJob, type TranslationKind,
} from "../store/translations.ts";
import { acquireJobLease, releaseJobLease, touchJobPoll } from "../store/translation-leases.ts";
import type { SubrequestBudget } from "../lib/subrequest-budget.ts";
import { runImageStep } from "./image-job.ts";
import { runVideoStep } from "./video-job.ts";

export const NO_KEY_MESSAGE = "Aidge API key is not configured on the server.";
/** Covers the worst-case step (10-minute video download timeout) so a live lease is never stolen. */
const LEASE_MS = 660_000;

function requireConnection(ctx: WorkerContext) {
  const conn = aidgeAuth(ctx);
  if (!conn.apiKey) throw new HttpError(400, NO_KEY_MESSAGE);
  return conn;
}

/** Validates the body, records the request (key hidden) and persists a "running" job; work starts on step/cron. */
export async function startTranslation(ctx: WorkerContext, kind: TranslationKind, body: Record<string, unknown>): Promise<TranslationJob> {
  const { input, params } = kind === "image" ? parseImageTranslationBody(body) : parseVideoTranslationBody(body);
  const { action } = resolveTranslationModel(await getTranslationCatalog(ctx), kind, body.model);
  const built = buildAidgeRequest(requireConnection(ctx), action, params);
  const id = newId("tj");
  return insertTranslationJob(ctx, id, kind, input, built.recorded);
}

export function parseKindFilter(raw: string | null): TranslationKind | undefined {
  if (raw === null || raw === "") return undefined;
  if (raw !== "image" && raw !== "video") throw new HttpError(400, "'kind' must be \"image\" or \"video\"");
  return raw;
}

export async function deleteTranslationJob(ctx: WorkerContext, id: string): Promise<void> {
  await getTranslationJob(ctx, id);
  await deleteTranslationJobRow(ctx, id);
  await deletePrefix(ctx.media, assetKey(`translations/${id}/`));
}

export interface AdvanceOptions {
  /** Video media copies into R2; quick polls set false and leave completion to a step or cron. */
  downloads?: boolean;
  /** Shared per-invocation external-fetch budget (cron); the unit is charged before it starts. */
  budget?: SubrequestBudget;
}

/** Worst-case external fetches: image call + result copies; video submit, or query + media. */
function advanceCost(job: TranslationJob, downloads: boolean): number {
  if (job.kind === "image") return 5;
  return job.upstreamTaskId ? (downloads ? 3 : 1) : 1;
}

/** Drives one unit of work synchronously and returns the updated job (404 when it does not exist). */
export async function advanceTranslationJob(ctx: WorkerContext, id: string, opts: AdvanceOptions = {}): Promise<TranslationJob> {
  const pre = await getTranslationJob(ctx, id); // 404 when missing
  if (pre.status !== "running") return pre;
  const leaseToken = await acquireJobLease(ctx, id, LEASE_MS);
  if (!leaseToken) return pre; // another executor holds the lease; we did no work
  const downloads = opts.downloads ?? true;
  try {
    // Re-read under the lease: a completer may have finished between the pre-read and the
    // acquire. Decisions and the budget charge use the fresh row, never the stale snapshot.
    const job = await getTranslationJob(ctx, id);
    if (job.status !== "running") return job;
    if (opts.budget && !opts.budget.consume(advanceCost(job, downloads))) return job;
    if (job.kind === "image") {
      await touchJobPoll(ctx, id);
      await runImageStep(ctx, job, leaseToken);
    } else {
      // Video: the first-submit claim or the post-query touch records last_poll_at.
      await runVideoStep(ctx, job, downloads, leaseToken);
    }
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    console.error(`translation ${id}: ${message}`);
    await failTranslationJob(ctx, id, { code: "InternalError", message: `Failed to process the job: ${message}` }, undefined, leaseToken).catch(() => undefined);
  } finally {
    await releaseJobLease(ctx, id, leaseToken);
  }
  return getTranslationJob(ctx, id);
}
