/**
 * Terminal states of an image translation task reported by QueryAsyncTaskResult:
 * COMPLETED -> copy each translated image into `images/translations/<jobId>/<lang>-<n>.<ext>`;
 * FAILED -> record Aidge's ErrorCode/ErrorMessage. A failed download still completes the job:
 * the remote URL is kept and the local `url` is null with a note.
 */
import type { AppContext } from "./app-context.ts";
import { isRecord } from "./http-utils.ts";
import { fileUrl } from "./paths.ts";
import { failTranslationJob } from "./translation-background-task.ts";
import { downloadImageFile, isHttpUrl, removeTranslationDir, translationDir } from "./translation-file-download.ts";
import { publicUrlHint } from "./translation-input-validation.ts";
import { findTranslationJob, updateTranslationJob, type TranslatedImage, type TranslationJob } from "./translation-job-store.ts";
import { parseTaskResult } from "./translation-video-result.ts";

const records = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Reads `ResultList` or `resultList`: the casing differs between the documented and the live shape. */
const field = (o: Record<string, unknown>, name: string): unknown => o[name] ?? o[name.charAt(0).toLowerCase() + name.slice(1)];

/**
 * The live async query puts the output in `Data.Result`, a JSON string with camelCase keys.
 * The API reference instead shows PascalCase fields directly in `Data`, so that is the fallback.
 */
function resultPayload(data: Record<string, unknown>): Record<string, unknown> {
  const nested = parseTaskResult(data.Result);
  return Object.keys(nested).length ? nested : data;
}

/** The top-level result list, falling back to the per-file result lists. */
export function extractResults(data: Record<string, unknown>): Array<{ language: string; fileUrl: string }> {
  const payload = resultPayload(data);
  const top = records(field(payload, "ResultList"));
  const list = top.length ? top : records(field(payload, "GenFiles")).flatMap((f) => records(field(f, "ResultList")));
  return list
    .map((r) => ({ language: str(field(r, "Language")), fileUrl: str(field(r, "FileUrl")) }))
    .filter((r) => isHttpUrl(r.fileUrl));
}

/** Pairs of source text and its translation from the per-file edit info, read defensively. */
export function extractTextAreas(data: Record<string, unknown>, source: string, target: string): Array<{ source: string; translated: string }> {
  const out: Array<{ source: string; translated: string }> = [];
  for (const file of records(field(resultPayload(data), "GenFiles"))) {
    const editInfo = field(file, "EditInfo");
    for (const area of records(isRecord(editInfo) ? field(editInfo, "TextAreas") : undefined)) {
      const texts = records(field(area, "Texts"));
      const value = (pred: (t: Record<string, unknown>) => boolean) => {
        const found = texts.find(pred);
        return found ? str(field(found, "Value")) : "";
      };
      const inLanguage = (code: string) => (t: Record<string, unknown>) => field(t, "Language") === code;
      const sourceText = str(field(area, "Content")) || value(inLanguage(source));
      const translated =
        value((t) => inLanguage(target)(t) && field(t, "Valid") !== false) || value(inLanguage(target)) ||
        value((t) => !inLanguage(source)(t) && str(field(t, "Value")) !== sourceText);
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

export async function completeImageJob(ctx: AppContext, job: TranslationJob, data: Record<string, unknown>): Promise<void> {
  const results = extractResults(data);
  if (!results.length) {
    failTranslationJob(ctx, job.id, { code: "NoResult", message: "Aidge reported COMPLETED but returned no translated image" });
    return;
  }
  const images = await saveResultImages(ctx, job.id, results);
  // The job may have been deleted while downloading; do not leave its files behind.
  if (!findTranslationJob(ctx, job.id)) {
    removeTranslationDir(ctx.imagesDir, job.id);
    return;
  }
  updateTranslationJob(ctx, job.id, {
    status: "done",
    result: {
      images,
      sourceUrl: str(job.input.imageUrl),
      textAreas: extractTextAreas(data, str(job.input.sourceLanguage), str(job.input.targetLanguage)),
      usage: data.UsageMap ?? null,
    },
  });
}

/** The error is read from `Data` (image API reference) or `Data.Error` (the shape video tasks use). */
export function failImageJob(ctx: AppContext, job: TranslationJob, data: Record<string, unknown>): void {
  const error = isRecord(data.Error) ? data.Error : data;
  const code = str(error.ErrorCode) || "TaskFailed";
  const hint = /Download/i.test(code) ? publicUrlHint(str(job.input.imageUrl)) : "";
  const message = (str(error.ErrorMessage) || "Aidge reported the image translation task as FAILED") + hint;
  failTranslationJob(ctx, job.id, { code, message });
}
