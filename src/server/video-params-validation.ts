/**
 * Video task parameters (resolution, duration, aspect ratio, audio, the HappyWan options task type,
 * return last frame and output format, and the slow-down factor for edits): defaults, lenient parsing of the
 * stored JSON column and strict validation of PATCH input (partial merge). Model-specific limits are
 * checked later per model by the video payload planner, not here.
 */
import { HttpError, isRecord } from "./http-utils.ts";
import {
  MAX_VIDEO_DURATION, SMART_DURATION, VIDEO_ASPECT_RATIOS, VIDEO_RESOLUTIONS, type VideoAspectRatio, type VideoResolution,
} from "./video-catalog-store.ts";
import { isSlowDownFactor, SLOW_DOWN_FACTORS } from "./video-slow-down.ts";

/** `auto` picks the mode from the references; `edit` / `extend` send `reference_task_type`. */
export const VIDEO_TASK_TYPES = ["auto", "edit", "extend"] as const;
export const VIDEO_OUTPUT_FORMATS = ["mp4", "mov"] as const;
export type VideoTaskType = (typeof VIDEO_TASK_TYPES)[number];
export type VideoOutputFormat = (typeof VIDEO_OUTPUT_FORMATS)[number];

export interface VideoParams {
  resolution: VideoResolution;
  /** Whole seconds 1..45, or -1 to let the model pick the length (smart duration). */
  duration: number;
  aspectRatio: VideoAspectRatio;
  audio: boolean;
  taskType: VideoTaskType;
  /** Ask for the final frame as an image (`return_last_frame`), for chaining shots. */
  returnLastFrame: boolean;
  outputFormat: VideoOutputFormat;
  /** Edits only: how much the reference video is slowed before the model edits it (1 = off). Never sent upstream. */
  slowDown: number;
}

export const DEFAULT_VIDEO_PARAMS: VideoParams = {
  resolution: "720P", duration: 5, aspectRatio: "16:9", audio: false, taskType: "auto", returnLastFrame: false, outputFormat: "mp4", slowDown: 1,
};

function checkField(params: VideoParams, key: keyof VideoParams, value: unknown): void {
  switch (key) {
    case "resolution":
      if (!VIDEO_RESOLUTIONS.includes(value as VideoResolution)) throw new HttpError(400, `'videoParams.resolution' must be one of: ${VIDEO_RESOLUTIONS.join(", ")}`);
      params.resolution = value as VideoResolution;
      return;
    case "duration":
      if (typeof value !== "number" || !Number.isInteger(value) || (value !== SMART_DURATION && (value < 1 || value > MAX_VIDEO_DURATION))) {
        throw new HttpError(400, `'videoParams.duration' must be an integer 1..${MAX_VIDEO_DURATION} or ${SMART_DURATION} (smart)`);
      }
      params.duration = value;
      return;
    case "aspectRatio":
      if (!VIDEO_ASPECT_RATIOS.includes(value as VideoAspectRatio)) throw new HttpError(400, `'videoParams.aspectRatio' must be one of: ${VIDEO_ASPECT_RATIOS.join(", ")}`);
      params.aspectRatio = value as VideoAspectRatio;
      return;
    case "audio":
    case "returnLastFrame":
      if (typeof value !== "boolean") throw new HttpError(400, `'videoParams.${key}' must be boolean`);
      params[key] = value;
      return;
    case "taskType":
      if (!VIDEO_TASK_TYPES.includes(value as VideoTaskType)) throw new HttpError(400, `'videoParams.taskType' must be one of: ${VIDEO_TASK_TYPES.join(", ")}`);
      params.taskType = value as VideoTaskType;
      return;
    case "outputFormat":
      if (!VIDEO_OUTPUT_FORMATS.includes(value as VideoOutputFormat)) throw new HttpError(400, `'videoParams.outputFormat' must be one of: ${VIDEO_OUTPUT_FORMATS.join(", ")}`);
      params.outputFormat = value as VideoOutputFormat;
      return;
    case "slowDown":
      if (!isSlowDownFactor(value)) throw new HttpError(400, `'videoParams.slowDown' must be one of: ${SLOW_DOWN_FACTORS.join(", ")}`);
      params.slowDown = value;
  }
}

const KEYS = Object.keys(DEFAULT_VIDEO_PARAMS) as (keyof VideoParams)[];

/** Validates a partial update and merges it over `current`; unknown keys are rejected. */
export function mergeVideoParams(current: VideoParams, patch: unknown): VideoParams {
  if (!isRecord(patch)) throw new HttpError(400, "'videoParams' must be an object");
  const unknown = Object.keys(patch).filter((k) => !KEYS.includes(k as keyof VideoParams));
  if (unknown.length) throw new HttpError(400, `Unknown videoParams field(s): ${unknown.join(", ")}`);
  const next = { ...current };
  for (const key of KEYS) if (key in patch) checkField(next, key, patch[key]);
  return next;
}

/** Stored column -> params; invalid or missing fields fall back to defaults so a stale row never breaks reads. */
export function parseStoredVideoParams(raw: string): VideoParams {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = {};
  }
  const params = { ...DEFAULT_VIDEO_PARAMS };
  if (!isRecord(parsed)) return params;
  for (const key of KEYS) {
    if (!(key in parsed)) continue;
    try {
      checkField(params, key, parsed[key]);
    } catch {
      // keep the default for this field
    }
  }
  return params;
}
