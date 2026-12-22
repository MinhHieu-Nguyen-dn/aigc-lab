/**
 * Media helpers of the public share viewer: URL guard (only same-origin "/s/<token>/m/<n>"
 * asset paths are rendered), clickable thumbnails / large previews, and a per-pane gallery
 * so clicking any asset opens the media viewer over every asset of that pane.
 */
import { h } from '../modules/dom-helpers.js';
import { openMediaLightbox } from '../modules/media-lightbox.js';

/** Snapshot asset URLs are relative "/s/…" paths; anything else is dropped. */
export function safeAssetUrl(url) {
  return typeof url === 'string' && url.startsWith('/s/') && !url.startsWith('//') ? url : null;
}

export const mediaKind = (value) => (value === 'video' || value === 'audio' ? value : 'image');

/** Collects the media of one pane in display order and opens the viewer over them. */
export function createPaneGallery() {
  const items = [];
  return {
    /** Register an item; returns a click handler that opens the viewer at it. */
    add(item) {
      const index = items.push(item) - 1;
      return () => openMediaLightbox({ items, index });
    },
  };
}

/**
 * Clickable media tile. `large` renders a result-sized preview, otherwise a reference thumbnail.
 * Videos show their first frame with a play marker; the viewer plays them.
 */
export function mediaTile({ url, kind, label, onOpen, large = false }) {
  let inner;
  if (kind === 'video') {
    inner = h('video', { src: `${url}#t=0.1`, muted: true, preload: 'metadata', playsinline: true, 'aria-hidden': 'true', tabindex: '-1' });
  } else if (kind === 'audio') {
    inner = h('span', { class: 'audio-thumb share-audio', 'aria-hidden': 'true' }, '♪');
  } else {
    inner = h('img', { src: url, alt: '', loading: 'lazy' });
  }
  return h('button', {
    type: 'button',
    class: `share-media share-media-${kind}${large ? ' share-media-large' : ''}`,
    'aria-label': `Xem ${label}`,
    title: label,
    onClick: onOpen,
  }, inner, kind === 'video' ? h('span', { class: 'share-play', 'aria-hidden': 'true' }, '▶') : null);
}
