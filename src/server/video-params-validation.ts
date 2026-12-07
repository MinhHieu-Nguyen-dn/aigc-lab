/**
 * Video task parameters (resolution, duration, aspect ratio, audio): defaults, lenient parsing of the
 * stored JSON column and strict validation of PATCH input (partial merge). Model-specific limits are
 * checked later per model by the video payload planner, not here.
 */
import { HttpError, isRecord } from "./http-utils.ts";
import {
  MAX_VIDEO_DURATION, VIDEO_ASPECT_RATIOS, VIDEO_RESOLUTIONS, type VideoAspectRatio, type VideoResolution,
} from "./video-catalog-store.ts";

export interface VideoParams {
  resolution: VideoResolution;
  /** Whole seconds, 1..30. */
  duration: number;
  aspectRatio: VideoAspectRatio;
  audio: boolean;
}

export const DEFAULT_VIDEO_PARAMS: VideoParams = { resolution: "720P", duration: 5, aspectRatio: "16:9", audio: false };

function checkField(params: VideoParams, key: keyof VideoParams, value: unknown): void {
  switch (key) {
    case "resolution":
      if (!VIDEO_RESOLUTIONS.includes(value as VideoResolution)) throw new HttpError(400, `'videoParams.resolution' must be one of: ${VIDEO_RESOLUTIONS.join(", ")}`);
      params.resolution = value as VideoResolution;
      return;
    case "duration":
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_VIDEO_DURATION) {
        throw new HttpError(400, `'videoParams.duration' must be an integer 1..${MAX_VIDEO_DURATION}`);
      }
      params.duration = value;
      return;
    case "aspectRatio":
      if (!VIDEO_ASPECT_RATIOS.includes(value as VideoAspectRatio)) throw new HttpError(400, `'videoParams.aspectRatio' must be one of: ${VIDEO_ASPECT_RATIOS.join(", ")}`);
      params.aspectRatio = value as VideoAspectRatio;
      return;
    case "audio":
      if (typeof value !== "boolean") throw new HttpError(400, "'videoParams.audio' must be boolean");
      params.audio = value;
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
