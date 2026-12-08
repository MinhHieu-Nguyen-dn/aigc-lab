/**
 * Worker image translation: one synchronous ImageTranslationPro call inside a step/cron
 * invocation, then each translated image copied into R2 under
 * assets/translations/<jobId>/<lang>-<n>.<ext>. A failed download still completes the job:
 * the remote URL is kept and the local `url` is null with a note.
 * The Bun app instead runs an async task (src/server/translation-task-poller.ts).
 */
import { describeFailure, sendAidgeRequest } from "../../../src/server/aidge-client.ts";
import { buildAidgeRequest } from "../../../src/server/aidge-request-builder.ts";
import { publicUrlHint } from "../../../src/server/translation-input-validation.ts";
import { isRecord } from "../lib/http.ts";
import { fileUrlFor } from "../lib/files.ts";
import { assetKey, deletePrefix } from "../lib/r2.ts";
import { aidgeAuth, type WorkerContext } from "../context.ts";
import {
  failTranslationJob, findTranslationJob, updateTranslationJob, type TranslatedImage, type TranslationJob,
} from "../store/translations.ts";
import { downloadImageToR2, isHttpUrl } from "./downloads.ts";

export const IMAGE_TRANSLATION_TIMEOUT_MS = 120_000;

const records = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** `Data.ResultList`, falling back to the per-file result lists in `Data.GenFiles`. */
function extractResults(data: Record<string, unknown>): Array<{ language: string; fileUrl: string }> {
  const top = records(data.ResultList);
  const list = top.length ? top : records(data.GenFiles).flatMap((f) => records(f.ResultList));
  return list.map((r) => ({ language: str(r.Language), fileUrl: str(r.FileUrl) })).filter((r) => isHttpUrl(r.fileUrl));
}

/** Pairs of source text and its translation from `GenFiles[].EditInfo.TextAreas`, read defensively. */
export function extractTextAreas(data: Record<string, unknown>, source: string, target: string): Array<{ source: string; translated: string }> {
  const out: Array<{ source: string; translated: string }> = [];
  for (const file of records(data.GenFiles)) {
    const editInfo = isRecord(file.EditInfo) ? file.EditInfo : {};
    for (const area of records(editInfo.TextAreas)) {
      const texts = records(area.Texts);
      const value = (pred: (t: Record<string, unknown>) => boolean) => str(texts.find(pred)?.Value);
      const sourceText = str(area.Content) || value((t) => t.Language === source);
      const translated =
        value((t) => t.Language === target && t.Valid !== false) || value((t) => t.Language === target) ||
        value((t) => t.Language !== source && str(t.Value) !== sourceText);
      if (sourceText || translated) out.push({ source: sourceText, translated });
    }
  }
  return out;
}

async function saveResultImages(ctx: WorkerContext, jobId: string, results: Array<{ language: string; fileUrl: string }>): Promise<TranslatedImage[]> {
  return Promise.all(
    results.map(async ({ language, fileUrl: remoteUrl }, i): Promise<TranslatedImage> => {
      const base = `${language.replace(/[^a-z0-9-]/gi, "") || "result"}-${i}`;
      try {
        const relPath = await downloadImageToR2(ctx, jobId, remoteUrl, base);
        return { language, url: fileUrlFor(relPath), remoteUrl };
      } catch (err) {
        return { language, url: null, remoteUrl, note: `Local copy failed: ${(err as Error).message}. The remote URL expires after 7 days.` };
      }
    }),
  );
}

/** One image step: the sync Aidge call plus the result copies. Operation and wire params come from the recorded request. */
export async function runImageStep(ctx: WorkerContext, job: TranslationJob, leaseToken: string): Promise<void> {
  const imageUrl = str(job.input.imageUrl);
  const built = buildAidgeRequest(aidgeAuth(ctx), job.request?.headers["x-acs-action"] ?? "ImageTranslationPro", job.request?.params ?? {});
  const outcome = await sendAidgeRequest(built, IMAGE_TRANSLATION_TIMEOUT_MS);
  if (!(await findTranslationJob(ctx, job.id))) return;
  if (!outcome.ok) {
    const code = outcome.code ?? "RequestFailed";
    await failTranslationJob(ctx, job.id, { code, message: describeFailure(outcome) + publicUrlHint(imageUrl) }, outcome.requestId, leaseToken);
    return;
  }
  const data = outcome.data ?? {};
  const results = extractResults(data);
  if (!results.length) {
    await failTranslationJob(ctx, job.id, { code: "NoResult", message: "Aidge returned no translated image" }, outcome.requestId, leaseToken);
    return;
  }
  const images = await saveResultImages(ctx, job.id, results);
  // The job may have been deleted while downloading; do not leave its files behind.
  if (!(await findTranslationJob(ctx, job.id))) {
    await deletePrefix(ctx.media, assetKey(`translations/${job.id}/`));
    return;
  }
  await updateTranslationJob(ctx, job.id, {
    status: "done",
    requestId: outcome.requestId,
    result: {
      images,
      sourceUrl: imageUrl,
      textAreas: extractTextAreas(data, str(job.input.sourceLanguage), str(job.input.targetLanguage)),
      usage: data.UsageMap ?? null,
    },
  }, leaseToken);
}
