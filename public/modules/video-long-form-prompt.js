/**
 * Long-form prompt aid for HappyWan: clips longer than 20 s (or smart duration) follow the
 * official long-form structure — a one-line summary, a global setup with prohibitions, then timed
 * segments with physical direction, audio and subtext. This module only detects when that
 * structure is expected but missing and supplies a template to start from.
 */
import { SMART_DURATION } from './video-model-eligibility.js';

export const LONG_FORM_THRESHOLD_SEC = 20;

/** A timed segment header such as "[00:00–00:08]" (any dash). */
const SEGMENT_RE = /\[\s*\d{1,2}:\d{2}\s*[-–—]\s*\d{1,2}:\d{2}\s*\]/;

/** True when the selected length calls for the long-form structure (an edit keeps its source length). */
export function needsLongForm(params, mode) {
  if (mode === 'edit') return false;
  return params.duration === SMART_DURATION || params.duration > LONG_FORM_THRESHOLD_SEC;
}

export const hasLongFormStructure = (prompt) => SEGMENT_RE.test(prompt ?? '');

/** Segments of about 8 s that cover the chosen length (three when the length is smart). */
function segmentRanges(seconds) {
  const total = seconds > 0 ? seconds : 24;
  const count = Math.max(2, Math.ceil(total / 8));
  const size = total / count;
  const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.round(s % 60)).padStart(2, '0')}`;
  return Array.from({ length: count }, (_, i) => `[${mmss(i * size)}–${mmss(Math.min(total, (i + 1) * size))}]`);
}

/** Template text for the long-form structure, sized to the chosen duration. */
export function longFormTemplate(seconds) {
  const segments = segmentRanges(seconds).map((range) => [
    range,
    'Physical direction: (who does what, camera move, framing)',
    'Audio: (dialogue, sound effects, music cue)',
    'Subtext: (the feeling or intent of this beat)',
  ].join('\n'));
  return [
    '[One-line summary] (the whole clip in one sentence)',
    '',
    '[Global setup]',
    'Characters: (name each one and tag the reference, e.g. @Image1)',
    'Location and time: ',
    'Look: (style, lighting, lens)',
    'Prohibitions: (what must not appear: text, extra people, cuts...)',
    '',
    ...segments.flatMap((s) => [s, '']),
  ].join('\n').trim();
}
