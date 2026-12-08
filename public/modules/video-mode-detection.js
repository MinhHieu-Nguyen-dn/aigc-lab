/**
 * Pure helpers for video task inputs, mirroring the server's video-mode-detection rules:
 * first + last frame → kf2v, first frame → i2v, any @reference → r2v, nothing → t2v;
 * a last frame without a first one, or frames mixed with @references, is an error.
 * Also numbers @reference chips per media type in ref order ("image 1", "video 1", "audio 1").
 */

export const VIDEO_MODES = ['t2v', 'i2v', 'kf2v', 'r2v'];
export const MODE_LABELS = {
  t2v: 'Text to video', i2v: 'Image to video', kf2v: 'First + last frame', r2v: 'Reference to video',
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
export function detectVideoMode(refs) {
  const first = frameRef(refs, 'first_frame');
  const last = frameRef(refs, 'last_frame');
  const references = promptRefs(refs);
  if ((first || last) && references.length) {
    return { mode: null, error: 'Use either first/last frames or @references, not both' };
  }
  if (last && !first) return { mode: null, error: 'A last frame needs a first frame' };
  if (first && last) return { mode: 'kf2v', error: null };
  if (first) return { mode: 'i2v', error: null };
  if (references.length) return { mode: 'r2v', error: null };
  return { mode: 't2v', error: null };
}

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
