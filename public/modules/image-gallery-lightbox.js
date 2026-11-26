/**
 * Full-size image viewer. Arrow buttons (or ←/→) move between images. For the images of a model
 * result the like/dislike buttons (or the L / K keys) rate the image on screen; items without a
 * runId (reference images) are view-and-download only.
 * When an item carries its API request (`requestInfo`) a collapsible block shows it; R toggles it.
 * Keys are bound to the document while the viewer is open, so they keep working after a
 * click moved focus onto a button that then became disabled.
 */
import { h } from './dom-helpers.js';
import { openModal } from './modal-dialogs.js';
import { renderRatingButtons } from './image-rating-buttons.js';
import { requestPanel } from './request-details.js';
import { formatBytes } from './format-helpers.js';

/**
 * @typedef {{url: string, title: string, caption?: string, image?: {rating?: string},
 *   runId?: string, modelKey?: string, index?: number}} GalleryItem
 * @param {{items: GalleryItem[], index?: number, onRated?: (item: GalleryItem, rating: string|null) => void}} opts
 */
export function openImageGallery({ items, index = 0, onRated }) {
  if (!items.length) return;
  let current = Math.min(Math.max(index, 0), items.length - 1);
  const many = items.length > 1;

  const img = h('img', { alt: '' });
  const prev = h('button', { type: 'button', class: 'lightbox-nav lightbox-prev', 'aria-label': 'Previous image', title: 'Previous (←)', onClick: () => go(-1) }, '‹');
  const next = h('button', { type: 'button', class: 'lightbox-nav lightbox-next', 'aria-label': 'Next image', title: 'Next (→)', onClick: () => go(1) }, '›');
  const counter = h('span', { class: 'lightbox-counter' });
  const caption = h('span', { class: 'muted' });
  const ratingHost = h('span', { class: 'row' });
  const download = h('a', { class: 'btn' }, 'Download');
  let ratings = null;

  const requestEl = requestPanel();
  const hintEl = h('p', { class: 'muted small lightbox-hint' });
  const content = h('figure', { class: 'lightbox' },
    h('div', { class: 'lightbox-stage' }, many ? prev : null, img, many ? next : null),
    h('figcaption', { class: 'lightbox-bar' },
      h('div', { class: 'row' }, many ? counter : null, caption),
      h('div', { class: 'row' }, ratingHost, download)),
    requestEl.element,
    hintEl);

  const modal = openModal({ title: '', content, wide: true, onClose: () => document.removeEventListener('keydown', onKey, true) });
  const heading = modal.dialog.querySelector('.modal-head h3');

  function show() {
    const item = items[current];
    heading.textContent = item.title;
    img.src = item.url;
    img.alt = item.title;
    counter.textContent = `${current + 1} / ${items.length}`;
    caption.textContent = item.caption ?? '';
    download.href = item.url;
    download.download = item.url.split('/').pop() || 'image.png';
    prev.disabled = current === 0;
    next.disabled = current === items.length - 1;
    const rateable = item.runId !== undefined;
    ratings = rateable
      ? renderRatingButtons({
        runId: item.runId, modelKey: item.modelKey, index: item.index, image: item.image,
        onRated: (rating) => onRated?.(item, rating),
      })
      : null;
    if (ratings) ratingHost.replaceChildren(ratings); else ratingHost.replaceChildren();
    requestEl.show(item.requestInfo);
    hintEl.textContent = [many && '← → switch', rateable && 'L like · K dislike', item.requestInfo && 'R request'].filter(Boolean).join(' · ');
  }

  function go(step) {
    const target = current + step;
    if (target < 0 || target >= items.length) return;
    current = target;
    show();
  }

  function onKey(e) {
    if (!modal.dialog.open || e.altKey || e.ctrlKey || e.metaKey) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      e.preventDefault();
      if (many) go(key === 'ArrowLeft' ? -1 : 1);
    } else if (key === 'r' && !e.repeat && requestEl.available()) {
      e.preventDefault();
      requestEl.toggle();
    } else if ((key === 'l' || key === 'k') && !e.repeat) {
      e.preventDefault();
      void ratings?.rate(key === 'l' ? 'like' : 'dislike');
    }
  }

  document.addEventListener('keydown', onKey, true);
  show();
}

/**
 * Open reference images (numbered in their send order) in the viewer, starting at refs[index].
 * Entries without a url (deleted references) are skipped but keep their number.
 */
export function openReferenceGallery(refs, index = 0) {
  const numbered = refs.map((ref, i) => ({ ref, number: i + 1 })).filter(({ ref }) => ref?.url);
  const items = numbered.map(({ ref, number }) => ({
    url: ref.url,
    title: `Reference image #${number}`,
    caption: [ref.filename, ref.bytes ? formatBytes(ref.bytes) : ''].filter(Boolean).join(' · '),
  }));
  openImageGallery({ items, index: Math.max(numbered.findIndex(({ number }) => number === index + 1), 0) });
}
