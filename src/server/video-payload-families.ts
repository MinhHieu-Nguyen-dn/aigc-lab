/**
 * Per-family request shapes for Model Studio video-synthesis (body `{model, input:{prompt, media?}, parameters}`):
 *  - wan:      media first_frame / last_frame / reference_image|video|audio in ref order;
 *              parameters resolution, ratio, duration, audio, seed, prompt_extend, watermark.
 *              HappyWan adds reference_task_type edit|extend (edit forces ratio adaptive and
 *              duration -1), return_last_frame and output_format; it takes no seed / prompt_extend.
 *  - pixverse: t2v/r2v take `size` (W*H table), it2v/kf2v take `resolution`; it2v/r2v media `image_url`
 *              (r2v adds `ref_name` = image{n}); kf2v media first_frame/last_frame; `audio` flag.
 *  - vidu:     media `image`; r2v sends both `resolution` and `size`, i2v `resolution` only.
 */
import type { VideoAspectRatio, VideoCatalogModel, VideoMedia, VideoMode, VideoResolution } from "./video-catalog-store.ts";
import type { VideoParams } from "./video-params-validation.ts";
import { supportsPromptExtend, supportsSeed } from "./video-catalog-optional-fields.ts";
import { SMART_DURATION } from "./video-catalog-store.ts";
import type { RefRole } from "./video-mode-detection.ts";

export interface VideoMediaItem {
  type: string;
  url: string;
  ref_name?: string;
}

/** A reference with the URL that will be sent (data URI / oss:// for real calls, a stand-in in previews). */
export interface ResolvedRef {
  media: VideoMedia;
  role: RefRole;
  url: string;
}

export interface FamilyRequest {
  media: VideoMediaItem[];
  parameters: Record<string, unknown>;
  omittedParams: string[];
  /** Set when the selected params cannot be expressed for this model (it is then not sent). */
  error?: string;
}

const SIZE_RATIOS: VideoAspectRatio[] = ["16:9", "4:3", "1:1", "3:4", "9:16"];
const PIXVERSE_SIZES: Partial<Record<VideoResolution, string[]>> = {
  "360P": ["640*360", "640*480", "640*640", "480*640", "360*640"],
  "540P": ["1024*576", "1024*768", "1024*1024", "768*1024", "576*1024"],
  "720P": ["1280*720", "1108*832", "960*960", "832*1108", "720*1280"],
  "1080P": ["1920*1080", "1664*1248", "1440*1440", "1248*1664", "1080*1920"],
};
const VIDU_SIZES: Partial<Record<VideoResolution, string[]>> = {
  "540P": ["1024*576", "1024*768", "1024*1024", "768*1024", "576*1024"],
  "720P": ["1280*720", "1280*960", "1280*1280", "960*1280", "720*1280"],
  "1080P": ["1920*1080", "1920*1440", "1808*1808", "1440*1920", "1080*1920"],
};

export function sizeFor(table: Partial<Record<VideoResolution, string[]>>, resolution: VideoResolution, ratio: VideoAspectRatio): string | undefined {
  const i = SIZE_RATIOS.indexOf(ratio);
  return i < 0 ? undefined : table[resolution]?.[i];
}

/**
 * True when the family request for this mode uses the aspect ratio (frame modes take it from the image;
 * a video edit keeps the source video's framing).
 */
export function usesAspectRatio(model: VideoCatalogModel, mode: VideoMode): boolean {
  if (mode === "edit") return false;
  return model.family === "wan" || mode === "t2v" || mode === "r2v";
}

/** Modes whose media are the `role: "ref"` references (the rest use first/last frame slots). */
export const REFERENCE_MODES: readonly VideoMode[] = ["r2v", "edit", "extend"];

const WAN_REF_TYPES: Record<VideoMedia, string> = { image: "reference_image", video: "reference_video", audio: "reference_audio" };

function frameItems(refs: ResolvedRef[], firstType: string): VideoMediaItem[] {
  const first = refs.find((r) => r.role === "first_frame");
  const last = refs.find((r) => r.role === "last_frame");
  return [...(first ? [{ type: firstType, url: first.url }] : []), ...(last ? [{ type: "last_frame", url: last.url }] : [])];
}

interface FamilyContext {
  model: VideoCatalogModel;
  mode: VideoMode;
  params: VideoParams;
  refs: ResolvedRef[];
}

function wanRequest({ mode, params, refs }: FamilyContext): Omit<FamilyRequest, "omittedParams"> {
  const media = REFERENCE_MODES.includes(mode)
    ? refs.filter((r) => r.role === "ref").map((r) => ({ type: WAN_REF_TYPES[r.media], url: r.url }))
    : frameItems(refs, "first_frame");
  if (mode === "edit") {
    // The API requires an edit to keep the source framing and length.
    return { media, parameters: { resolution: params.resolution, ratio: "adaptive", duration: SMART_DURATION, reference_task_type: "edit" } };
  }
  const parameters: Record<string, unknown> = { resolution: params.resolution, ratio: params.aspectRatio, duration: params.duration };
  if (mode === "extend") parameters.reference_task_type = "extend";
  return { media, parameters };
}

function pixverseRequest({ mode, params, refs }: FamilyContext): Omit<FamilyRequest, "omittedParams"> {
  const parameters: Record<string, unknown> = {};
  let media: VideoMediaItem[] = [];
  if (mode === "t2v" || mode === "r2v") {
    const size = sizeFor(PIXVERSE_SIZES, params.resolution, params.aspectRatio);
    if (!size) return { media, parameters, error: `no ${params.resolution} size for aspect ratio ${params.aspectRatio}` };
    parameters.size = size;
    if (mode === "r2v") {
      media = refs.filter((r) => r.role === "ref").map((r, i) => ({ type: "image_url", url: r.url, ref_name: `image${i + 1}` }));
    }
  } else {
    parameters.resolution = params.resolution;
    media = mode === "i2v" ? frameItems(refs, "image_url").slice(0, 1) : frameItems(refs, "first_frame");
  }
  parameters.duration = params.duration;
  return { media, parameters };
}

function viduRequest({ mode, params, refs }: FamilyContext): Omit<FamilyRequest, "omittedParams"> {
  const parameters: Record<string, unknown> = { resolution: params.resolution };
  if (mode === "r2v") {
    const size = sizeFor(VIDU_SIZES, params.resolution, params.aspectRatio);
    if (!size) return { media: [], parameters, error: `no ${params.resolution} size for aspect ratio ${params.aspectRatio}` };
    parameters.size = size;
  }
  parameters.duration = params.duration;
  const media = mode === "r2v"
    ? refs.filter((r) => r.role === "ref").map((r) => ({ type: "image", url: r.url }))
    : frameItems(refs, "image").slice(0, 1);
  return { media, parameters };
}

/**
 * Builds media + parameters for one model; seed / prompt_extend / audio / last frame / output format /
 * watermark are handled uniformly here from the model's capability flags.
 */
export function buildFamilyRequest(model: VideoCatalogModel, mode: VideoMode, params: VideoParams, refs: ResolvedRef[], seed: number | null, promptExtend: boolean): FamilyRequest {
  const ctx = { model, mode, params, refs };
  const base = model.family === "wan" ? wanRequest(ctx) : model.family === "pixverse" ? pixverseRequest(ctx) : viduRequest(ctx);
  const omittedParams: string[] = [];
  const parameters = { ...base.parameters };
  if (!usesAspectRatio(model, mode) && params.aspectRatio !== "adaptive") omittedParams.push("ratio");
  if (model.supportsAudio) parameters.audio = params.audio;
  else if (params.audio) omittedParams.push("audio");
  if (seed !== null) {
    if (supportsSeed(model)) parameters.seed = seed;
    else omittedParams.push("seed");
  }
  // Only Wan 3.0 documents prompt rewriting; the others would reject or ignore the flag.
  if (supportsPromptExtend(model)) parameters.prompt_extend = promptExtend;
  else if (promptExtend) omittedParams.push("prompt_extend");
  if (params.returnLastFrame) {
    if (model.supportsLastFrame) parameters.return_last_frame = true;
    else omittedParams.push("return_last_frame");
  }
  if (params.outputFormat === "mov") {
    if (model.supportsMov) parameters.output_format = "mov";
    else omittedParams.push("output_format");
  }
  parameters.watermark = false;
  return { media: base.media, parameters, omittedParams, ...(base.error ? { error: base.error } : {}) };
}
