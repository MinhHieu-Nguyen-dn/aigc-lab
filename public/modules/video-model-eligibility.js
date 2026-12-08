/**
 * Pure checks of a video catalog model against the current task inputs (detected mode,
 * resolution, duration, aspect ratio, @reference counts) plus the per-model cost estimate.
 */
import { countRefsByMedia } from './video-mode-detection.js';

export const DEFAULT_VIDEO_PARAMS = Object.freeze({ resolution: '720P', duration: 5, aspectRatio: '16:9', audio: false });
export const DURATION_LIMITS = Object.freeze({ min: 1, max: 30 });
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
    duration: Number.isInteger(duration) && duration >= DURATION_LIMITS.min && duration <= DURATION_LIMITS.max
      ? duration : DEFAULT_VIDEO_PARAMS.duration,
    aspectRatio: nonEmpty(v.aspectRatio) ? v.aspectRatio : DEFAULT_VIDEO_PARAMS.aspectRatio,
    audio: Boolean(v.audio),
  };
}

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
 * `usesAspectRatio`: non-Wan frame modes (i2v / kf2v) take the ratio from the first frame.
 */
export function usesAspectRatio(model, mode) {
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
  const { min, max } = model.durations ?? {};
  if ((Number.isFinite(min) && params.duration < min) || (Number.isFinite(max) && params.duration > max)) {
    problems.push(`Duration ${params.duration}s outside ${min ?? '?'}–${max ?? '?'}s`);
  }
  const ratios = Array.isArray(model.aspectRatios) ? model.aspectRatios : [];
  if (ratios.length && !ratios.includes(params.aspectRatio) && (!mode || usesAspectRatio(model, mode))) {
    problems.push(`Aspect ratio ${params.aspectRatio} not supported`);
  }
  if (mode === 'r2v') {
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

/** Estimated USD cost of one run of this model, or null when unpriced. */
export function estimateVideoCost(model, params) {
  const price = videoPricePerSecond(model, params);
  return price === null ? null : price * params.duration;
}
