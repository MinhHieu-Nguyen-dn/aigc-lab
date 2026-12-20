/**
 * Builds the exact Model Studio video-synthesis request body for one model and decides per-model
 * eligibility: the model must offer the detected mode, the selected resolution / duration / aspect
 * ratio and enough reference slots per media type. Ineligible models are not sent (ok:false).
 * Models flagged `unreleased` are not pre-blocked: they are sent and fail gracefully upstream.
 * Stored and previewed payloads use `<image #k: file, bytes>` stand-ins, never file data or signed URLs.
 */
import { compileVideoPrompt } from "./prompt-compiler.ts";
import { SMART_DURATION, type VideoCatalogModel, type VideoMedia, type VideoMode } from "./video-catalog-store.ts";
import { buildFamilyRequest, usesAspectRatio, type ResolvedRef, type VideoMediaItem } from "./video-payload-families.ts";
import type { VideoParams } from "./video-params-validation.ts";
import type { RefRole } from "./video-mode-detection.ts";

export interface VideoInputRef {
  id: string;
  order: number;
  filename: string;
  bytes: number;
  media: VideoMedia;
  role: RefRole;
}

export interface VideoGenerationInputs {
  /** Stored prompt with `{{ref:<id>}}` chips; compiled per model (templates differ). */
  prompt: string;
  negativePrompt: string;
  seed: number | null;
  promptExtend: boolean;
  videoParams: VideoParams;
  mode: VideoMode;
  refs: VideoInputRef[];
}

export interface VideoUpstreamBody {
  model: string;
  input: { prompt: string; negative_prompt?: string; media?: VideoMediaItem[] };
  parameters: Record<string, unknown>;
}

export interface VideoModelPlan {
  apiModel: string;
  ok: boolean;
  error?: string;
  mode: VideoMode;
  compiledText: string;
  omittedParams: string[];
  payload: VideoUpstreamBody;
}

export const MODE_LABELS: Record<VideoMode, string> = {
  t2v: "text-to-video", i2v: "single-frame image-to-video", kf2v: "first+last frame video", r2v: "reference-to-video",
  edit: "video editing", extend: "video extension",
};

/** API model id for the mode, or the model's first id when it lacks the mode (for display only). */
export function apiModelFor(model: VideoCatalogModel, mode: VideoMode): string {
  return model.modes[mode] ?? Object.values(model.modes)[0] ?? model.key;
}

export function abbreviatedRefUrl(ref: VideoInputRef): string {
  return `<${ref.media} #${ref.order}: ${ref.filename}, ${ref.bytes} bytes>`;
}

/** Builds the body with the given URL per ref id (stand-ins for previews, data URIs / oss:// for calls). */
export function buildVideoBody(model: VideoCatalogModel, inputs: VideoGenerationInputs, urlFor: (ref: VideoInputRef) => string) {
  const compiledText = compileVideoPrompt(inputs.prompt, inputs.refs, model.refTemplates);
  const resolved: ResolvedRef[] = inputs.refs.map((r) => ({ media: r.media, role: r.role, url: urlFor(r) }));
  const family = buildFamilyRequest(model, inputs.mode, inputs.videoParams, resolved, inputs.seed, inputs.promptExtend);
  const input: VideoUpstreamBody["input"] = { prompt: compiledText };
  const negative = inputs.negativePrompt.trim();
  if (negative) {
    if (model.supportsNegativePrompt) input.negative_prompt = negative;
    else family.omittedParams.unshift("negative_prompt");
  }
  if (family.media.length) input.media = family.media;
  const body: VideoUpstreamBody = { model: apiModelFor(model, inputs.mode), input, parameters: family.parameters };
  return { body, compiledText, omittedParams: family.omittedParams, familyError: family.error };
}

/** First reason the model cannot run these inputs, or undefined when it can. */
function ineligibility(model: VideoCatalogModel, inputs: VideoGenerationInputs): string | undefined {
  const { mode, videoParams: p } = inputs;
  if (!model.modes[mode]) return `${model.label} does not support ${MODE_LABELS[mode]}`;
  if (!model.resolutions.includes(p.resolution)) return `${model.label} does not offer ${p.resolution} (available: ${model.resolutions.join(", ")})`;
  const lastOnly = mode === "i2v" && !inputs.refs.some((r) => r.role === "first_frame");
  if (lastOnly && !model.supportsLastFrameOnly) return `${model.label} needs a first frame (a last frame alone is not supported)`;
  // An edit always runs at the source video's length (duration -1), whatever is selected.
  if (mode !== "edit") {
    if (p.duration === SMART_DURATION) {
      if (!model.supportsSmartDuration) return `${model.label} needs a fixed duration (smart duration is not supported)`;
    } else if (p.duration < model.durations.min || p.duration > model.durations.max) {
      return `${model.label} supports ${model.durations.min}-${model.durations.max}s, not ${p.duration}s`;
    }
  }
  if (usesAspectRatio(model, mode) && !model.aspectRatios.includes(p.aspectRatio)) {
    return `${model.label} does not support aspect ratio ${p.aspectRatio} (available: ${model.aspectRatios.join(", ")})`;
  }
  for (const media of ["image", "video", "audio"] as const) {
    const count = inputs.refs.filter((r) => r.role === "ref" && r.media === media).length;
    if (count > model.maxRefs[media]) return `${model.label} accepts at most ${model.maxRefs[media]} reference ${media}(s) but ${count} were provided`;
  }
  return undefined;
}

export function planVideoModel(model: VideoCatalogModel, inputs: VideoGenerationInputs): VideoModelPlan {
  const { body, compiledText, omittedParams, familyError } = buildVideoBody(model, inputs, abbreviatedRefUrl);
  const reason = ineligibility(model, inputs) ?? (familyError ? `${model.label}: ${familyError}` : undefined);
  return {
    apiModel: body.model, ok: !reason, mode: inputs.mode, compiledText, omittedParams, payload: body,
    ...(reason ? { error: `${reason}; not sent to the API.` } : {}),
  };
}
