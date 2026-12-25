/**
 * Pure checks of a video catalog model against the current task inputs (detected mode,
 * resolution, duration, aspect ratio, @reference counts) plus the per-model cost estimate.
 * Mirrors the server's planner (video-payload-builder.ts `ineligibility`) and cost estimate.
 */
import { countRefsByMedia, isLastFrameOnly, VIDEO_TASK_TYPES } from './video-mode-detection.js';

export const DEFAULT_VIDEO_PARAMS = Object.freeze({
  resolution: '720P', duration: 5, aspectRatio: '16:9', audio: false, taskType: 'auto', returnLastFrame: false, outputFormat: 'mp4', slowDown: 1,
});
export const DURATION_LIMITS = Object.freeze({ min: 1, max: 45 });
/** Duration -1: the model picks the length (models with `supportsSmartDuration`). */
export const SMART_DURATION = -1;
export const VIDEO_OUTPUT_FORMATS = ['mp4', 'mov'];
/** How many times slower the source of an edit can be made for the model; 1 (off) is not listed. */
export const SLOW_DOWN_FACTORS = [1.25, 1.5, 1.75, 2];
/** Modes whose @references may include videos that are billed as input seconds. */
const REFERENCE_MODES = ['r2v', 'edit', 'extend'];
/** Display order only; the selectable values come from the catalog models (see optionUnion). */
const DISPLAY_ORDER = {
  resolutions: ['360P', '480P', '540P', '720P', '1080P'],
  aspectRatios: ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
};

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/** Task video params with defaults filled in for missing / malformed fields. */
export function normalizeVideoParams(value) {
  const v = value && typeof value === 'object' ? value : {};
  const duration = Number(v.duration);
  return {
    resolution: nonEmpty(v.resolution) ? v.resolution : DEFAULT_VIDEO_PARAMS.resolution,
    duration: duration === SMART_DURATION || (Number.isInteger(duration) && duration >= DURATION_LIMITS.min && duration <= DURATION_LIMITS.max)
      ? duration : DEFAULT_VIDEO_PARAMS.duration,
    aspectRatio: nonEmpty(v.aspectRatio) ? v.aspectRatio : DEFAULT_VIDEO_PARAMS.aspectRatio,
    audio: Boolean(v.audio),
    taskType: VIDEO_TASK_TYPES.includes(v.taskType) ? v.taskType : DEFAULT_VIDEO_PARAMS.taskType,
    returnLastFrame: Boolean(v.returnLastFrame),
    outputFormat: VIDEO_OUTPUT_FORMATS.includes(v.outputFormat) ? v.outputFormat : DEFAULT_VIDEO_PARAMS.outputFormat,
    slowDown: SLOW_DOWN_FACTORS.includes(v.slowDown) ? v.slowDown : DEFAULT_VIDEO_PARAMS.slowDown,
  };
}

/** The slow-down setting survives a change of task type but only applies to edits (1 = off). */
export const activeSlowDown = (params) => (params.taskType === 'edit' ? params.slowDown ?? 1 : 1);

/**
 * Union of a model array field ('resolutions' | 'aspectRatios') over `models`, in a stable
 * display order (known values first, unknown ones after in catalog order). `current` is always
 * included so a saved value never silently disappears from its select.
 */
export function optionUnion(models, field, current) {
  const seen = new Set();
  for (const m of models) for (const v of Array.isArray(m[field]) ? m[field] : []) if (nonEmpty(v)) seen.add(v);
  if (nonEmpty(current)) seen.add(current);
  const order = DISPLAY_ORDER[field] ?? [];
  const rank = (v) => (order.includes(v) ? order.indexOf(v) : order.length);
  return [...seen].sort((a, b) => rank(a) - rank(b));
}

/**
 * True when the model's request for this mode carries the aspect ratio. Mirrors the server's
 * `usesAspectRatio`: an edit follows its source video (ratio "adaptive"), and non-Wan frame
 * modes (i2v / kf2v) take the ratio from the first frame.
 */
export function usesAspectRatio(model, mode) {
  if (mode === 'edit') return false;
  return model.family === 'wan' || mode === 't2v' || mode === 'r2v';
}

/**
 * Reasons this model cannot run the inputs (empty array = eligible).
 * `mode` may be null when inputs conflict; that is reported by the editor, not per model.
 */
export function videoModelProblems(model, { mode, params, refs }) {
  const problems = [];
  if (mode && !model.modes?.[mode]) problems.push(`No ${mode.toUpperCase()} mode`);
  const resolutions = Array.isArray(model.resolutions) ? model.resolutions : [];
  if (resolutions.length && !resolutions.includes(params.resolution)) {
    problems.push(`${params.resolution} not supported (${resolutions.join(', ')})`);
  }
  if (mode === 'i2v' && isLastFrameOnly(refs) && !model.supportsLastFrameOnly) problems.push('Needs a first frame');
  // An edit always runs at the source video's length, whatever duration is selected.
  if (mode !== 'edit') {
    const { min, max } = model.durations ?? {};
    if (params.duration === SMART_DURATION) {
      if (!model.supportsSmartDuration) problems.push('No smart duration');
    } else if ((Number.isFinite(min) && params.duration < min) || (Number.isFinite(max) && params.duration > max)) {
      problems.push(`Duration ${params.duration}s outside ${min ?? '?'}–${max ?? '?'}s`);
    }
  }
  const ratios = Array.isArray(model.aspectRatios) ? model.aspectRatios : [];
  if (ratios.length && !ratios.includes(params.aspectRatio) && (!mode || usesAspectRatio(model, mode))) {
    problems.push(`Aspect ratio ${params.aspectRatio} not supported`);
  }
  if (REFERENCE_MODES.includes(mode)) {
    const counts = countRefsByMedia(refs);
    for (const media of ['image', 'video', 'audio']) {
      const limit = Number(model.maxRefs?.[media] ?? 0);
      if (counts[media] > limit) problems.push(`${counts[media]} ${media} refs > max ${limit}`);
    }
  }
  return problems;
}

/** Price per second for the params (audio price when audio is on and priced), or null. */
export function videoPricePerSecond(model, params) {
  const audioPrice = params.audio ? model.audioPricePerSecond?.[params.resolution] : undefined;
  const price = Number.isFinite(audioPrice) ? audioPrice : model.pricePerSecond?.[params.resolution];
  return Number.isFinite(price) ? price : null;
}

/**
 * Estimated USD cost of one run of this model, or null when unpriced or the length is unknown.
 * `refVideoSeconds` lists the lengths of the @reference videos in order (null while one is not yet
 * probed): models with `inputPricePerSecond` bill those seconds too, and an edit's output is as long
 * as its source (the first video). A slowed edit is billed for the slowed seconds. Smart duration (-1) has no length to price before the run.
 */
export function estimateVideoCost(model, params, { mode = null, refVideoSeconds = [] } = {}) {
  const price = videoPricePerSecond(model, params);
  if (price === null) return null;
  const inPrice = model.inputPricePerSecond?.[params.resolution];
  const needsSeconds = mode === 'edit' || Number.isFinite(inPrice);
  // Ref video lengths matter only when they set the output length or are billed as input.
  const known = REFERENCE_MODES.includes(mode) ? refVideoSeconds : [];
  if (known === null && needsSeconds) return null;
  const slow = mode === 'edit' ? activeSlowDown(params) : 1;
  const videos = (known ?? []).map((seconds) => seconds * slow);
  const outputSec = mode === 'edit' ? videos[0] : params.duration;
  if (!(outputSec > 0)) return null;
  const inputCost = Number.isFinite(inPrice) ? inPrice * videos.reduce((a, b) => a + b, 0) : 0;
  const total = price * outputSec + inputCost;
  return Number.isFinite(total) ? total : null;
}
