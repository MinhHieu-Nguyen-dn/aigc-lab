/**
 * Slow-down for video edits. The browser slows the reference video before the run, the model edits
 * the slow file, and the browser then restores the original speed and audio. The server never
 * processes video: it stores the two uploads and keeps track of which step a result is in.
 * Shared by the Bun server and the Worker (pure: no Bun/Node APIs).
 */
import { HttpError } from "./http-utils.ts";
import { MIME_BY_EXT } from "./ref-media-validation.ts";
import type { RefJson } from "./ref-store.ts";
import type { ModelResult, ResultVideo } from "./run-store.ts";
import type { VideoParams } from "./video-params-validation.ts";

/** 1 is off. Larger factors stretch the reference video, which gives the model more frames per movement. */
export const SLOW_DOWN_FACTORS = [1, 1.25, 1.5, 1.75, 2] as const;

/** Containers the browser can retime without re-encoding. */
const RETIMABLE_EXTS = ["mp4", "mov"];

/** Longest restored video accepted, in seconds; far above any model's output, it only rejects nonsense. */
const MAX_RESTORED_SECONDS = 3600;

export const isSlowDownFactor = (value: unknown): value is number =>
  typeof value === "number" && (SLOW_DOWN_FACTORS as readonly number[]).includes(value);

export const extOf = (filename: string): string => (filename.match(/\.([a-z0-9]+)$/i)?.[1] ?? "").toLowerCase();

/** The setting survives a change of task type but only applies to edits. */
export const activeSlowDown = (params: Pick<VideoParams, "taskType" | "slowDown">): number =>
  params.taskType === "edit" ? params.slowDown : 1;

function assertRetimable(ref: Pick<RefJson, "filename" | "media">): void {
  if (ref.media !== "video" || !RETIMABLE_EXTS.includes(extOf(ref.filename))) {
    throw new HttpError(400, `Slow-down works on MP4 and MOV reference videos, not on ${ref.filename}`);
  }
}

/** Which reference a run must slow down and by how much; null when slow-down is off. 400 when it cannot apply. */
export function slowDownPlan(refs: RefJson[], params: VideoParams): { ref: RefJson; factor: number } | null {
  const factor = activeSlowDown(params);
  if (factor === 1) return null;
  const videos = refs.filter((r) => r.media === "video");
  if (videos.length !== 1) throw new HttpError(400, "Slow-down needs exactly one reference video");
  assertRetimable(videos[0]!);
  return { ref: videos[0]!, factor };
}

/**
 * Name of an uploaded slowed video. The factor is part of the name, so a run started with another
 * factor does not find the file.
 */
export const slowInputName = (ref: Pick<RefJson, "id" | "filename">, factor: number): string =>
  `${ref.id}-x${factor}.${extOf(ref.filename)}`;

/** Validates `?refId=&factor=` of a slowed upload against the task's references. */
export function slowInputTarget(refs: RefJson[], query: URLSearchParams): { ref: RefJson; factor: number; ext: string; mime: string } {
  const factor = Number(query.get("factor"));
  if (!isSlowDownFactor(factor) || factor === 1) {
    throw new HttpError(400, `'factor' must be one of: ${SLOW_DOWN_FACTORS.slice(1).join(", ")}`);
  }
  const ref = refs.find((r) => r.id === query.get("refId"));
  if (!ref) throw new HttpError(404, "Reference not found");
  assertRetimable(ref);
  const ext = extOf(ref.filename);
  return { ref, factor, ext, mime: MIME_BY_EXT[ext]! };
}

export const missingSlowInput = (factor: number): HttpError =>
  new HttpError(400, `The slowed ${factor}x copy of the reference video was not uploaded; start the run again`);

/** Validates `?durationSec=`: the source video's length, which only the browser has measured. */
export function restoredSeconds(query: URLSearchParams): number {
  const seconds = Number(query.get("durationSec"));
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_RESTORED_SECONDS) {
    throw new HttpError(400, "'durationSec' must be the length of the source video in seconds");
  }
  return Math.round(seconds * 1000) / 1000;
}

/**
 * The video still waiting for its speed restore. Null when it was already restored, so repeating an
 * upload whose answer got lost is harmless; 409 when the result never had a slow-down or is not finished.
 */
export function videoAwaitingRestore(result: ModelResult): ResultVideo | null {
  const video = result.status === "ok" ? result.videos?.[0] : undefined;
  if (video?.restore) return video;
  if (video?.slowed) return null;
  throw new HttpError(409, "This result is not waiting for its speed to be restored");
}

/** The result with the restored video in place of the slow one, at the same index so its rating stays attached. */
export function withRestoredVideo(result: ModelResult, final: { url: string; bytes: number; durationSec: number }): ModelResult {
  const [{ restore, ...slow }, ...others] = result.videos as [ResultVideo, ...ResultVideo[]];
  return { ...result, videos: [{ ...slow, ...final, slowed: { url: slow.url, factor: restore!.factor } }, ...others] };
}
