/**
 * Output container of a finished video task. Shared by the Bun poller and the Worker (pure: no Bun/Node APIs).
 * A model that does not support `.mov` was sent no `output_format`, so its result is always MP4.
 */
import type { VideoCatalogModel } from "./video-catalog-store.ts";
import type { VideoParams } from "./video-params-validation.ts";

export type VideoFileExt = "mp4" | "mov";

/** Extension the downloaded result is stored under, from what the request actually asked for. */
export function videoFileExt(params: Pick<VideoParams, "outputFormat"> | undefined, model: Pick<VideoCatalogModel, "supportsMov"> | undefined): VideoFileExt {
  return params?.outputFormat === "mov" && model?.supportsMov ? "mov" : "mp4";
}

export function videoContentType(ext: VideoFileExt): string {
  return ext === "mov" ? "video/quicktime" : "video/mp4";
}

/** ISO-BMFF / QuickTime top-level atoms a valid MP4 or MOV file can start with. */
const CONTAINER_ATOMS = ["ftyp", "moov", "wide", "mdat", "free", "skip", "pnot"];

/** True when the first 8+ bytes look like an MP4 (must start with `ftyp`) or a QuickTime file. */
export function looksLikeVideoContainer(head: Uint8Array, ext: VideoFileExt): boolean {
  if (head.length < 8) return false;
  const atom = String.fromCharCode(...head.subarray(4, 8));
  return ext === "mp4" ? atom === "ftyp" : CONTAINER_ATOMS.includes(atom);
}

/**
 * Extension for a finished result: from the `output_format` the request actually sent, so a
 * registry change between submit and completion cannot mislabel the file. Results stored before
 * the payload was recorded fall back to the params and catalog model.
 */
export function resultFileExt(
  payload: { parameters?: Record<string, unknown> } | null | undefined,
  params: Pick<VideoParams, "outputFormat"> | undefined,
  model: Pick<VideoCatalogModel, "supportsMov"> | undefined,
): VideoFileExt {
  if (payload?.parameters) return payload.parameters.output_format === "mov" ? "mov" : "mp4";
  return videoFileExt(params, model);
}
