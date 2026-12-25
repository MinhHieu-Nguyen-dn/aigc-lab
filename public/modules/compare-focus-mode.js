/**
 * Focus mode: 2–4 chosen results of one run shown large, side by side. Video results share one
 * synchronized transport (play/pause, seek, restart, mute); image results show their images
 * large. Each panel keeps its like / dislike buttons, and blind aliases are respected.
 * The panel is only rebuilt when the selection, blind state or the chosen results change, so
 * polling does not restart playback.
 */
import { h, button } from './dom-helpers.js';
import { renderRatingButtons } from './image-rating-buttons.js';
import { recordRating } from './run-controller.js';
import { createSyncedVideoControls } from './synced-video-controls.js';
import { blindSafeError } from './compare-blind-mode.js';
import { pendingRestore } from './restore-speed-controller.js';

export const FOCUS_MIN = 2;
export const FOCUS_MAX = 4;

function mediaOf(result) {
  // The model's slow output is not the result; it is replaced once its speed is restored.
  if (pendingRestore(result)) return { kind: 'video', items: [] };
  if (Array.isArray(result.videos) && result.videos.length) return { kind: 'video', items: result.videos };
  return { kind: 'image', items: Array.isArray(result.images) ? result.images : [] };
}

/** @param {{onExit: () => void, onRated?: () => void}} opts */
export function createCompareFocusMode({ onExit, onRated }) {
  const el = h('section', { class: 'focus-mode', 'aria-label': 'Focus comparison', hidden: true });
  let signature = null;
  let controls = null;

  function teardown() {
    controls?.dispose();
    controls = null;
  }

  function panel(run, { result, alias }, videos) {
    const name = alias ?? (result.label || result.modelKey);
    const { kind, items } = mediaOf(result);
    const media = items.map((item, i) => {
      const node = kind === 'video'
        ? h('video', { src: item.url, preload: 'metadata', playsInline: true, muted: true, 'aria-label': `${name} · video ${i + 1}` })
        : h('img', { src: item.url, alt: `${name} · image ${i + 1}` });
      if (kind === 'video') videos.push(node);
      return h('figure', { class: 'focus-media' }, node,
        h('figcaption', { class: 'row between small' },
          h('span', { class: 'muted' }, items.length > 1 ? `#${i + 1}` : ''),
          renderRatingButtons({
            runId: run.id, modelKey: result.modelKey, index: i, image: item,
            onRated: (rating) => { recordRating(run.id, result.modelKey, i, rating); onRated?.(); },
          })));
    });
    return h('article', { class: 'focus-panel' },
      h('h4', {}, name),
      media.length ? media : h('p', { class: 'muted' }, blindSafeError(result, alias) || (pendingRestore(result) ? 'Restoring the original speed…' : 'No output.')));
  }

  /**
   * Show the chosen results (in the given display order) or hide when fewer than FOCUS_MIN.
   * @param {object} run
   * @param {{result: object, alias: string|null}[]} chosen
   */
  function show(run, chosen) {
    const next = chosen.length >= FOCUS_MIN
      ? JSON.stringify([run.id, chosen.map(({ result, alias }) => [result.modelKey, alias, result.status,
        (result.videos ?? result.images ?? []).map((m) => m.url)])])
      : null;
    if (next === signature) return;
    signature = next;
    teardown();
    if (!next) {
      el.hidden = true;
      el.replaceChildren();
      return;
    }
    const videos = [];
    const panels = chosen.map((item) => panel(run, item, videos));
    // Muted is a property; set it explicitly so autoplay policies allow synced playback.
    videos.forEach((v) => { v.muted = true; });
    controls = videos.length ? createSyncedVideoControls(videos) : null;
    el.hidden = false;
    el.replaceChildren(
      h('header', { class: 'row between' },
        h('h4', {}, `Focus · ${chosen.length} results`),
        button('Exit focus', () => onExit(), { title: 'Back to the card grid' })),
      controls ? controls.el : null,
      h('div', { class: `focus-grid count-${chosen.length}` }, panels));
  }

  function hide() { show(null, []); }

  return { el, show, hide, dispose: teardown };
}
