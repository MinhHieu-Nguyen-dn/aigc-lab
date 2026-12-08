/**
 * Worker port of src/server/translation-video-result.ts: COMPLETED tasks parse the `Result`
 * JSON string and stream the video (and dubbed audio, if any) into R2 under
 * assets/translations/<jobId>/; FAILED tasks record Aidge's ErrorCode/ErrorMessage.
 */
import { isRecord } from "../lib/http.ts";
import { fileUrlFor } from "../lib/files.ts";
import { assetKey, deletePrefix } from "../lib/r2.ts";
import { publicUrlHint } from "../../../src/server/translation-input-validation.ts";
import type { WorkerContext } from "../context.ts";
import {
  failTranslationJob, findTranslationJob, updateTranslationJob,
  type TranslationJob, type VideoTranslationResult,
} from "../store/translations.ts";
import {
  audioExtension, fetchForDownload, isHttpUrl, streamResponseToR2, VIDEO_DOWNLOAD_LIMIT, VIDEO_DOWNLOAD_TIMEOUT_MS,
} from "./downloads.ts";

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

export async function completeVideoJob(ctx: WorkerContext, job: TranslationJob, data: Record<string, unknown>, leaseToken: string): Promise<void> {
  const result = parseTaskResult(data.Result);
  const httpOnly = (v: unknown) => (isHttpUrl(str(v)) ? str(v) : "");
  const remoteVideoUrl = httpOnly(result.videoUrl) || httpOnly(result.resultUrl);
  const remoteAudioUrl = httpOnly(result.targetAudioUrl);
  if (!remoteVideoUrl && !remoteAudioUrl) {
    await failTranslationJob(ctx, job.id, { code: "NoResult", message: "Aidge reported COMPLETED but returned no video or audio URL" }, undefined, leaseToken);
    return;
  }
  const notes: string[] = [];
  let videoUrl: string | null = null;
  let audioUrl: string | null = null;
  if (remoteVideoUrl) {
    try {
      const res = await fetchForDownload(remoteVideoUrl, VIDEO_DOWNLOAD_LIMIT, VIDEO_DOWNLOAD_TIMEOUT_MS);
      const relPath = `translations/${job.id}/video.mp4`;
      await streamResponseToR2(ctx, relPath, res, VIDEO_DOWNLOAD_LIMIT);
      videoUrl = fileUrlFor(relPath);
    } catch (err) {
      notes.push(`Video local copy failed: ${(err as Error).message}`);
    }
  }
  if (remoteAudioUrl) {
    try {
      const res = await fetchForDownload(remoteAudioUrl, VIDEO_DOWNLOAD_LIMIT, VIDEO_DOWNLOAD_TIMEOUT_MS);
      // The extension comes from the URL or the response content type, so no temp rename is needed.
      const relPath = `translations/${job.id}/audio.${audioExtension(remoteAudioUrl, res.headers.get("content-type") ?? "")}`;
      await streamResponseToR2(ctx, relPath, res, VIDEO_DOWNLOAD_LIMIT);
      audioUrl = fileUrlFor(relPath);
    } catch (err) {
      notes.push(`Audio local copy failed: ${(err as Error).message}`);
    }
  }
  // The job may have been deleted while downloading; do not leave its files behind.
  if (!(await findTranslationJob(ctx, job.id))) {
    await deletePrefix(ctx.media, assetKey(`translations/${job.id}/`));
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
  await updateTranslationJob(ctx, job.id, { status: "done", result: out }, leaseToken);
}

export async function failVideoJob(ctx: WorkerContext, job: TranslationJob, data: Record<string, unknown>, leaseToken: string): Promise<void> {
  const error = isRecord(data.Error) ? data.Error : {};
  const code = str(error.ErrorCode) || "TaskFailed";
  const hint = /Download/i.test(code) ? publicUrlHint(str(job.input.videoUrl)) : "";
  const message = (str(error.ErrorMessage) || "Aidge reported the video translation task as FAILED") + hint;
  await updateTranslationJob(ctx, job.id, {
    status: "error",
    error: { code, message },
    result: { videoUrl: null, remoteVideoUrl: null, usage: data.UsageMap ?? null, upstreamStatus: str(data.Status) },
  }, leaseToken);
}
