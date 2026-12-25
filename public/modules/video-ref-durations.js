/**
 * Lengths of uploaded reference videos, read from `<video>` metadata in the browser (the server
 * does not store them). Used by the cost estimate: models such as HappyWan bill input video seconds,
 * and an edit is as long as its source. Each ref URL is probed once; listeners re-render when a
 * probe finishes. A video whose metadata cannot be read counts as unknown (no estimate).
 */
import { promptRefs, refMedia } from './video-mode-detection.js';

/** url -> seconds (number), null while probing, or NaN when unreadable. */
const cache = new Map();
const listeners = new Set();

function probe(url) {
  cache.set(url, null);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  const done = (seconds) => {
    cache.set(url, seconds);
    video.removeAttribute('src');
    video.load();
    listeners.forEach((fn) => fn());
  };
  video.addEventListener('loadedmetadata', () => done(Number.isFinite(video.duration) ? video.duration : NaN), { once: true });
  video.addEventListener('error', () => done(NaN), { once: true });
  video.src = url;
}

/**
 * Seconds of each @reference video in ref order: null while one is still being probed, [NaN] when
 * one could not be read (no estimate can be made from it). Starts probing unseen URLs.
 */
export function refVideoSeconds(refs) {
  const videos = promptRefs(refs).filter((r) => refMedia(r) === 'video' && r.url);
  const out = [];
  for (const ref of videos) {
    if (!cache.has(ref.url)) probe(ref.url);
    const seconds = cache.get(ref.url);
    if (seconds === null) return null; // still probing
    if (!(seconds > 0)) return [NaN]; // unreadable: the cost cannot be known
    out.push(seconds);
  }
  return out;
}

/** Calls `fn` whenever a probe finishes; returns the unsubscribe function. */
export function onRefDurations(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
