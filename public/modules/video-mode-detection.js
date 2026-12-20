/**
 * Pure helpers for video task inputs, mirroring the server's video-mode-detection rules.
 * Task type "auto": first + last frame → kf2v, one frame (first or last) → i2v, any @reference → r2v,
 * nothing → t2v. Task type "edit": rewrite a reference video. Task type "extend": continue one
 * reference video or bridge two. Frames mixed with @references are an error.
 * Also numbers @reference chips per media type in ref order ("image 1", "video 1", "audio 1").
 */

export const VIDEO_MODES = ['t2v', 'i2v', 'kf2v', 'r2v', 'edit', 'extend'];
export const VIDEO_TASK_TYPES = ['auto', 'edit', 'extend'];
export const MODE_LABELS = {
  t2v: 'Text to video', i2v: 'Single-frame image to video', kf2v: 'First + last frame', r2v: 'Reference to video',
  edit: 'Video editing', extend: 'Video extension',
};
const MEDIA_NAMES = { image: 'Image', video: 'Video', audio: 'Audio' };

/** Media type of a ref; rows created before video tasks existed are images. */
export const refMedia = (ref) => (ref?.media === 'video' || ref?.media === 'audio' ? ref.media : 'image');
/** Role of a ref; rows created before video tasks existed are plain references. */
export const refRole = (ref) => (ref?.role === 'first_frame' || ref?.role === 'last_frame' ? ref.role : 'ref');

/** Refs usable as @mentions (role "ref"), in task order. */
export function promptRefs(refs) {
  return (Array.isArray(refs) ? refs : []).filter((r) => refRole(r) === 'ref');
}

/** The ref filling a frame slot ('first_frame' | 'last_frame'), or null. */
export function frameRef(refs, role) {
  return (Array.isArray(refs) ? refs : []).find((r) => refRole(r) === role) ?? null;
}

/** `{ mode, error }`: mode is null when the inputs conflict. */
export function detectVideoMode(refs, taskType = 'auto') {
  const first = frameRef(refs, 'first_frame');
  const last = frameRef(refs, 'last_frame');
  const references = promptRefs(refs);
  if ((first || last) && references.length) {
    return { mode: null, error: 'Use either first/last frames or @references, not both' };
  }
  const videos = references.filter((r) => refMedia(r) === 'video').length;
  if (taskType === 'edit') {
    if (first || last || !videos) return { mode: null, error: 'Edit needs a reference video to edit (and no first/last frames)' };
    return { mode: 'edit', error: null };
  }
  if (taskType === 'extend') {
    if (first || last || !videos || videos > 2 || references.length !== videos) {
      return { mode: null, error: 'Extend takes one reference video to continue, or two to bridge, and no other references' };
    }
    return { mode: 'extend', error: null };
  }
  if (first && last) return { mode: 'kf2v', error: null };
  if (first || last) return { mode: 'i2v', error: null };
  if (references.length) return { mode: 'r2v', error: null };
  return { mode: 't2v', error: null };
}

/** True when the refs hold a last frame but no first frame (only some models accept that). */
export const isLastFrameOnly = (refs) => Boolean(frameRef(refs, 'last_frame') && !frameRef(refs, 'first_frame'));

/** Map refId → { media, n, label } for @reference chips, numbered per media type in ref order. */
export function mediaNumbering(refs) {
  const counters = { image: 0, video: 0, audio: 0 };
  const out = new Map();
  for (const ref of promptRefs(refs)) {
    const media = refMedia(ref);
    counters[media] += 1;
    out.set(ref.id, { media, n: counters[media], label: `${MEDIA_NAMES[media]} ${counters[media]}` });
  }
  return out;
}

/** Count @reference refs per media type. */
export function countRefsByMedia(refs) {
  const counts = { image: 0, video: 0, audio: 0 };
  for (const ref of promptRefs(refs)) counts[refMedia(ref)] += 1;
  return counts;
}
