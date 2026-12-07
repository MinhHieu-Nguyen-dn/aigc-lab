/**
 * Estimated USD cost of a finished video task from the upstream `usage` block (pure).
 *  - Wan bills `usage.duration` (input + output seconds) at the tier of `usage.served_model`
 *    (a prime request may be served, and billed, by the standard model).
 *  - Other families bill output seconds at the selected resolution, using the audio price when audio is on.
 * Returns undefined when the model has no price for the resolution.
 */
import { isRecord } from "./http-utils.ts";
import type { VideoCatalogModel, VideoFamily, VideoResolution } from "./video-catalog-store.ts";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

export interface VideoCostInput {
  model: VideoCatalogModel;
  catalog: VideoCatalogModel[];
  resolution: VideoResolution;
  audio: boolean;
  requestedSeconds: number;
  usage: unknown;
}

/** The catalog model whose API ids include the served model, else the requested model. */
function billedModel(model: VideoCatalogModel, catalog: VideoCatalogModel[], served: unknown): VideoCatalogModel {
  if (typeof served !== "string" || !served) return model;
  if (Object.values(model.modes).includes(served)) return model;
  return catalog.find((m) => m.family === model.family && Object.values(m.modes).includes(served)) ?? model;
}

export function estimateVideoCost({ model, catalog, resolution, audio, requestedSeconds, usage }: VideoCostInput): number | undefined {
  const u = isRecord(usage) ? usage : {};
  let price: number | undefined;
  let seconds: number;
  if (model.family === "wan") {
    price = billedModel(model, catalog, u.served_model).pricePerSecond[resolution] ?? model.pricePerSecond[resolution];
    seconds = num(u.duration) ?? num(u.output_video_duration) ?? requestedSeconds;
  } else {
    price = (audio ? model.audioPricePerSecond?.[resolution] : undefined) ?? model.pricePerSecond[resolution];
    seconds = num(u.output_video_duration) ?? num(u.duration) ?? requestedSeconds;
  }
  if (price === undefined) return undefined;
  return Math.round(price * seconds * 1e6) / 1e6;
}

/**
 * Duration of the output video in seconds when usage reports it. Wan's `usage.duration` is billed
 * input + output seconds, so for Wan (or an unknown family) only `output_video_duration` counts.
 */
export function outputSeconds(usage: unknown, family: VideoFamily | undefined): number | undefined {
  const u = isRecord(usage) ? usage : {};
  const output = num(u.output_video_duration);
  if (family === undefined || family === "wan") return output;
  return output ?? num(u.duration);
}
