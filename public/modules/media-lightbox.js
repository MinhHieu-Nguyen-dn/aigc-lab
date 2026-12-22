/**
 * Media viewer for images, videos and audio (task references and shared-task assets).
 * Arrow buttons or ←/→ move between items; a counter, caption and Download link sit below.
 * Videos play with controls; any playing media is paused when switching items or closing.
 * Used by the authenticated app and the public share viewer, so it imports only the modules
 * the share viewer may load (dom-helpers, modal-dialogs, format-helpers).
 */
import { h } from './dom-helpers.js';
import { openModal } from './modal-dialogs.js';
import { formatBytes } from './format-helpers.js';

const KINDS = new Set(['image', 'video', 'audio']);

/** Caption "filename · 1.20 MB" from whichever parts are known. */
export function mediaCaption(filename, bytes) {
  return [filename, Number(bytes) > 0 ? formatBytes(bytes) : ''].filter(Boolean).join(' · ');
}

function renderMedia(item) {
  if (item.kind === 'video') {
    return h('video', { class: 'lightbox-media', src: item.url, controls: true, autoplay: true, playsinline: true, preload: 'metadata' });
  }
  if (item.kind === 'audio') {
    return h('audio', { class: 'lightbox-media lightbox-audio', src: item.url, controls: true, autoplay: true, preload: 'metadata' });
  }
  return h('img', { class: 'lightbox-media', src: item.url, alt: item.title ?? '' });
}

function stopMedia(el) {
  if (el instanceof HTMLMediaElement) {
    el.pause();
    // Dropping the source stops any in-flight download of a large video.
    el.removeAttribute('src');
    el.load();
  }
}

/** File name for the Download attribute: the item filename, else the last URL path segment. */
function downloadName(item) {
  if (item.filename) return item.filename;
  const last = String(item.url).split('?')[0].split('/').pop();
  return last || 'media';
}

/**
 * @typedef {{url: string, kind?: 'image'|'video'|'audio', title?: string, caption?: string,
 *   filename?: string}} MediaItem
 * @param {{items: MediaItem[], index?: number}} opts
 */
export function openMediaLightbox({ items, index = 0 }) {
  const list = (Array.isArray(items) ? items : [])
    .filter((item) => item && typeof item.url === 'string' && item.url)
    .map((item) => ({ ...item, kind: KINDS.has(item.kind) ? item.kind : 'image' }));
  if (!list.length) return;
  let current = Math.min(Math.max(Number(index) || 0, 0), list.length - 1);
  const many = list.length > 1;

  const stage = h('div', { class: 'lightbox-stage' });
  const prev = h('button', { type: 'button', class: 'lightbox-nav lightbox-prev', 'aria-label': 'Previous', title: 'Previous (←)', onClick: () => go(-1) }, '‹');
  const next = h('button', { type: 'button', class: 'lightbox-nav lightbox-next', 'aria-label': 'Next', title: 'Next (→)', onClick: () => go(1) }, '›');
  const counter = h('span', { class: 'lightbox-counter' });
  const caption = h('span', { class: 'muted' });
  const download = h('a', { class: 'btn', rel: 'noopener' }, 'Download');
  let mediaEl = null;

  const content = h('figure', { class: 'lightbox media-lightbox' },
    stage,
    h('figcaption', { class: 'lightbox-bar' },
      h('div', { class: 'row' }, many ? counter : null, caption),
      h('div', { class: 'row' }, download)),
    many ? h('p', { class: 'muted small lightbox-hint' }, '← → switch') : null);

  const modal = openModal({
    title: '', content, wide: true,
    onClose: () => {
      document.removeEventListener('keydown', onKey, true);
      stopMedia(mediaEl);
    },
  });
  const heading = modal.dialog.querySelector('.modal-head h3');

  function show() {
    const item = list[current];
    stopMedia(mediaEl);
    mediaEl = renderMedia(item);
    stage.replaceChildren(...[many ? prev : null, mediaEl, many ? next : null].filter(Boolean));
    heading.textContent = item.title ?? '';
    counter.textContent = `${current + 1} / ${list.length}`;
    caption.textContent = item.caption ?? '';
    download.href = item.url;
    download.download = downloadName(item);
    prev.disabled = current === 0;
    next.disabled = current === list.length - 1;
  }

  function go(step) {
    const target = current + step;
    if (target < 0 || target >= list.length) return;
    current = target;
    show();
  }

  function onKey(e) {
    if (!modal.dialog.open || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    // Leave arrow keys to a focused media element so seeking with the keyboard still works.
    if (e.target instanceof HTMLMediaElement) return;
    e.preventDefault();
    if (many) go(e.key === 'ArrowLeft' ? -1 : 1);
  }

  document.addEventListener('keydown', onKey, true);
  show();
}
