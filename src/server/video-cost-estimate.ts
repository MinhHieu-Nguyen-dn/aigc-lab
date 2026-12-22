/**
 * Estimated USD cost of a finished video task from the upstream `usage` block (pure).
 *  - Wan bills `usage.duration` (input + output seconds) at the tier of `usage.served_model`
 *    (a prime request may be served, and billed, by the standard model).
 *  - A model with `inputPricePerSecond` (HappyWan) bills reference-video input seconds and output
 *    seconds at separate prices when usage reports both.
 *  - Other families bill output seconds at the selected resolution, using the audio price when audio is on.
 * Returns undefined when the model has no price for the resolution, or the length is unknown
 * (smart duration -1 with no usage).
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
  const requested = requestedSeconds > 0 ? requestedSeconds : undefined;
  if (model.family === "wan") {
    const billed = billedModel(model, catalog, u.served_model);
    price = billed.pricePerSecond[resolution] ?? model.pricePerSecond[resolution];
    const inPrice = billed.inputPricePerSecond?.[resolution];
    const inSec = num(u.input_video_duration);
    const outSec = num(u.output_video_duration);
    if (inPrice !== undefined && price !== undefined && inSec !== undefined && outSec !== undefined) {
      return Math.round((inSec * inPrice + outSec * price) * 1e6) / 1e6;
    }
    const total = num(u.duration) ?? outSec ?? requested;
    if (total === undefined) return undefined;
    seconds = total;
  } else {
    price = (audio ? model.audioPricePerSecond?.[resolution] : undefined) ?? model.pricePerSecond[resolution];
    const total = num(u.output_video_duration) ?? num(u.duration) ?? requested;
    if (total === undefined) return undefined;
    seconds = total;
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

/**
 * Length the request fixed, if any: an edit always sends -1 (output follows the source video) and
 * smart duration lets the model choose, so neither gives a usable length when usage is missing.
 */
export function requestedSecondsFor(params: { duration: number } | undefined, mode: string | undefined): number | undefined {
  if (!params || mode === "edit" || params.duration <= 0) return undefined;
  return params.duration;
}
