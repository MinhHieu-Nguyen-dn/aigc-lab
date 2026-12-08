/**
 * Executes an image translation job: calls ImageTranslationPro (sync, up to ~60s), then copies each
 * translated image into `images/translations/<jobId>/<lang>-<n>.<ext>`. A failed download still
 * completes the job: the remote URL is kept and the local `url` is null with a note.
 */
import type { AppContext } from "./app-context.ts";
import { describeFailure, sendAidgeRequest } from "./aidge-client.ts";
import type { BuiltAidgeRequest } from "./aidge-request-builder.ts";
import { isRecord } from "./http-utils.ts";
import { fileUrl } from "./paths.ts";
import { failTranslationJob } from "./translation-background-task.ts";
import { downloadImageFile, isHttpUrl, removeTranslationDir, translationDir } from "./translation-file-download.ts";
import { publicUrlHint } from "./translation-input-validation.ts";
import { findTranslationJob, updateTranslationJob, type TranslatedImage } from "./translation-job-store.ts";

export const IMAGE_TRANSLATION_TIMEOUT_MS = 120_000;

export interface ImageJobInput {
  imageUrl: string;
  sourceLanguage: string;
  targetLanguage: string;
}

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

async function saveResultImages(ctx: AppContext, jobId: string, results: Array<{ language: string; fileUrl: string }>): Promise<TranslatedImage[]> {
  const dir = translationDir(ctx.imagesDir, jobId);
  return Promise.all(
    results.map(async ({ language, fileUrl: remoteUrl }, i): Promise<TranslatedImage> => {
      const base = `${language.replace(/[^a-z0-9-]/gi, "") || "result"}-${i}`;
      try {
        const abs = await downloadImageFile(remoteUrl, dir, base);
        return { language, url: fileUrl(ctx.imagesDir, abs), remoteUrl };
      } catch (err) {
        return { language, url: null, remoteUrl, note: `Local copy failed: ${(err as Error).message}. The remote URL expires after 7 days.` };
      }
    }),
  );
}

export async function executeImageJob(ctx: AppContext, jobId: string, built: BuiltAidgeRequest, input: ImageJobInput): Promise<void> {
  const outcome = await sendAidgeRequest(built, IMAGE_TRANSLATION_TIMEOUT_MS);
  if (!findTranslationJob(ctx, jobId)) return;
  if (!outcome.ok) {
    const code = outcome.code ?? "RequestFailed";
    failTranslationJob(ctx, jobId, { code, message: describeFailure(outcome) + publicUrlHint(input.imageUrl) }, outcome.requestId);
    return;
  }
  const data = outcome.data ?? {};
  const results = extractResults(data);
  if (!results.length) {
    failTranslationJob(ctx, jobId, { code: "NoResult", message: "Aidge returned no translated image" }, outcome.requestId);
    return;
  }
  const images = await saveResultImages(ctx, jobId, results);
  // The job may have been deleted while downloading; do not leave its files behind.
  if (!findTranslationJob(ctx, jobId)) {
    removeTranslationDir(ctx.imagesDir, jobId);
    return;
  }
  updateTranslationJob(ctx, jobId, {
    status: "done",
    requestId: outcome.requestId,
    result: {
      images,
      sourceUrl: input.imageUrl,
      textAreas: extractTextAreas(data, input.sourceLanguage, input.targetLanguage),
      usage: data.UsageMap ?? null,
    },
  });
}
