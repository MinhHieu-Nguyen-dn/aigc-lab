/**
 * Terminal states of a video translation task reported by QueryAsyncTaskResult:
 * COMPLETED -> parse the `Result` JSON string and copy the video (and dubbed audio, if any) into
 * `images/translations/<jobId>/`; FAILED -> record Aidge's ErrorCode/ErrorMessage.
 */
import { renameSync } from "node:fs";
import type { AppContext } from "./app-context.ts";
import { isRecord } from "./http-utils.ts";
import { fileUrl } from "./paths.ts";
import { failTranslationJob } from "./translation-background-task.ts";
import {
  isHttpUrl, audioExtension, downloadToFile, removeTranslationDir, translationDir, VIDEO_DOWNLOAD_LIMIT, VIDEO_DOWNLOAD_TIMEOUT_MS,
} from "./translation-file-download.ts";
import { publicUrlHint } from "./translation-input-validation.ts";
import { findTranslationJob, updateTranslationJob, type TranslationJob, type VideoTranslationResult } from "./translation-job-store.ts";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** `Data.Result` is documented as a JSON string; an object is accepted too. */
export function parseTaskResult(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function durationOf(result: Record<string, unknown>): number | undefined {
  const n = typeof result.duration === "number" ? result.duration : Number.parseFloat(str(result.duration));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export async function completeVideoJob(ctx: AppContext, job: TranslationJob, data: Record<string, unknown>): Promise<void> {
  const result = parseTaskResult(data.Result);
  const httpOnly = (v: unknown) => (isHttpUrl(str(v)) ? str(v) : "");
  const remoteVideoUrl = httpOnly(result.videoUrl) || httpOnly(result.resultUrl);
  const remoteAudioUrl = httpOnly(result.targetAudioUrl);
  if (!remoteVideoUrl && !remoteAudioUrl) {
    failTranslationJob(ctx, job.id, { code: "NoResult", message: "Aidge reported COMPLETED but returned no video or audio URL" });
    return;
  }
  const dir = translationDir(ctx.imagesDir, job.id);
  const notes: string[] = [];
  let videoUrl: string | null = null;
  let audioUrl: string | null = null;
  if (remoteVideoUrl) {
    try {
      const abs = `${dir}/video.mp4`;
      await downloadToFile(remoteVideoUrl, abs, VIDEO_DOWNLOAD_LIMIT, VIDEO_DOWNLOAD_TIMEOUT_MS);
      videoUrl = fileUrl(ctx.imagesDir, abs);
    } catch (err) {
      notes.push(`Video local copy failed: ${(err as Error).message}`);
    }
  }
  if (remoteAudioUrl) {
    try {
      const tmp = `${dir}/audio.download`;
      const { contentType } = await downloadToFile(remoteAudioUrl, tmp, VIDEO_DOWNLOAD_LIMIT, VIDEO_DOWNLOAD_TIMEOUT_MS);
      const abs = `${dir}/audio.${audioExtension(remoteAudioUrl, contentType)}`;
      renameSync(tmp, abs);
      audioUrl = fileUrl(ctx.imagesDir, abs);
    } catch (err) {
      notes.push(`Audio local copy failed: ${(err as Error).message}`);
    }
  }
  // The job may have been deleted while downloading; do not leave its files behind.
  if (!findTranslationJob(ctx, job.id)) {
    removeTranslationDir(ctx.imagesDir, job.id);
    return;
  }
  const durationSec = durationOf(result);
  const out: VideoTranslationResult = {
    videoUrl, remoteVideoUrl: remoteVideoUrl || null,
    ...(remoteAudioUrl ? { audioUrl, remoteAudioUrl } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    usage: data.UsageMap ?? null,
    upstreamStatus: str(data.Status),
    ...(notes.length ? { note: `${notes.join("; ")}. Remote URLs expire after 7 days.` } : {}),
  };
  updateTranslationJob(ctx, job.id, { status: "done", result: out });
}

export function failVideoJob(ctx: AppContext, job: TranslationJob, data: Record<string, unknown>): void {
  const error = isRecord(data.Error) ? data.Error : {};
  const code = str(error.ErrorCode) || "TaskFailed";
  const hint = /Download/i.test(code) ? publicUrlHint(str(job.input.videoUrl)) : "";
  const message = (str(error.ErrorMessage) || "Aidge reported the video translation task as FAILED") + hint;
  updateTranslationJob(ctx, job.id, {
    status: "error",
    error: { code, message },
    result: { videoUrl: null, remoteVideoUrl: null, usage: data.UsageMap ?? null, upstreamStatus: str(data.Status) },
  });
}
