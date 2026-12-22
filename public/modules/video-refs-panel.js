/**
 * Video task @references panel: upload images / videos / audio (button, drop, paste), media
 * thumbnails labelled per media type ("Image 1", "Video 1"…), drag-to-reorder and remove.
 * Clicking a thumbnail opens the media viewer over all listed references in panel order.
 * Only role "ref" refs are listed; frame refs live in video-frame-slots.js. Reorders send the
 * full contiguous order (references first, then frames) to PUT /api/tasks/:tid/refs/order.
 */
import { h, clear, button } from './dom-helpers.js';
import { api, enc } from './api-client.js';
import { reportError, showToast } from './toast-notifications.js';
import { confirmAction } from './modal-dialogs.js';
import { formatBytes } from './format-helpers.js';
import { enqueueSerial } from './task-autosave.js';
import { dragHasFiles } from './ref-upload.js';
import { uploadVideoRefFiles, mediaFilesFrom, VIDEO_REF_ACCEPT } from './video-ref-upload.js';
import { renderRefThumb } from './ref-media-thumb.js';
import { openMediaLightbox, mediaCaption } from './media-lightbox.js';
import { createReorderDragState, bindReorderDrag } from './ref-reorder-drag.js';
import { promptRefs, refRole, refMedia, mediaNumbering } from './video-mode-detection.js';

/** The panel of the currently mounted video task receives pasted media files. */
let activePanel = null;
document.addEventListener('paste', (e) => {
  if (!activePanel?.el.isConnected) return;
  const files = mediaFilesFrom(e.clipboardData);
  if (!files.length) return;
  e.preventDefault();
  void activePanel.upload(files);
});

/**
 * @param {{task: object, reloadRefs: () => Promise<void>, onRefsChanged: () => void,
 *   onRefRemoved: (refId: string) => void}} opts — reloadRefs refreshes task.refs from the server.
 */
export function createVideoRefsPanel({ task, reloadRefs, onRefsChanged, onRefRemoved }) {
  const fileInput = h('input', {
    type: 'file', accept: VIDEO_REF_ACCEPT, multiple: true, hidden: true,
    onChange: (e) => { const files = [...e.target.files]; e.target.value = ''; void upload(files); },
  });
  const status = h('span', { class: 'muted small' });
  const list = h('ol', { class: 'ref-list' });
  const drag = createReorderDragState();
  // Some browsers still deliver a click right after a drag ends; ignore it so a reorder never opens the viewer.
  const CLICK_AFTER_DRAG_MS = 300;
  let lastDragEndAt = 0;
  const el = h('section', { class: 'ref-panel', 'aria-label': 'References' },
    h('div', { class: 'row between' },
      h('div', {}, h('span', { class: 'field-label' }, '@References'), ' ', status),
      button('Upload files', () => fileInput.click())),
    h('p', { class: 'field-note' }, 'Images, videos (≤100 MB) or audio (≤15 MB) for reference-to-video. Numbered per type in this order; drag to reorder, drop or paste files here.'),
    list, fileInput);

  el.addEventListener('dragover', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    el.classList.add('drop-active');
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop-active'); });
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop-active');
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    void upload(mediaFilesFrom(e.dataTransfer));
  });

  async function upload(files) {
    if (!files.length) return;
    status.textContent = `Uploading ${files.length}…`;
    el.classList.add('busy');
    try {
      const count = await uploadVideoRefFiles(task.id, files, 'ref');
      if (count) {
        await reloadRefs();
        showToast(`${count} reference${count > 1 ? 's' : ''} uploaded`, 'success');
      }
    } finally {
      status.textContent = '';
      el.classList.remove('busy');
    }
  }

  async function applyOrder(refIds) {
    const previous = task.refs;
    const frames = previous.filter((r) => refRole(r) !== 'ref').map((r) => r.id);
    const ids = [...refIds, ...frames];
    const byId = new Map(previous.map((r) => [r.id, r]));
    task.refs = ids.map((id, i) => ({ ...byId.get(id), order: i }));
    onRefsChanged();
    try {
      await enqueueSerial(() => api.put(`/api/tasks/${enc(task.id)}/refs/order`, { ids }));
    } catch (err) {
      task.refs = previous;
      onRefsChanged();
      reportError(err, 'Could not reorder references');
    }
  }

  async function remove(ref, label) {
    const ok = await confirmAction({
      title: 'Remove reference',
      message: `Remove ${label} (${ref.filename ?? 'file'})? Its @${label} chips are removed from the prompt.`,
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    try {
      await api.del(`/api/tasks/${enc(task.id)}/refs/${enc(ref.id)}`);
      task.refs = task.refs.filter((r) => r.id !== ref.id);
      onRefRemoved(ref.id);
      onRefsChanged();
    } catch (err) { reportError(err, 'Could not remove reference'); }
  }

  /** Open the viewer over the listed references (panel order), starting at `refId`. */
  function preview(refId) {
    if (Date.now() - lastDragEndAt < CLICK_AFTER_DRAG_MS) return;
    const refs = promptRefs(task.refs).filter((r) => r.url);
    const numbering = mediaNumbering(task.refs);
    const items = refs.map((r) => ({
      url: r.url, kind: refMedia(r), filename: r.filename,
      title: numbering.get(r.id)?.label ?? 'Reference', caption: mediaCaption(r.filename, r.bytes),
    }));
    openMediaLightbox({ items, index: Math.max(refs.findIndex((r) => r.id === refId), 0) });
  }

  function renderItem(ref, label) {
    const li = h('li', { class: 'ref-item', draggable: true, dataset: { refId: ref.id }, title: ref.filename },
      h('span', { class: 'ref-number' }, label),
      renderRefThumb(ref, {
        class: 'ref-thumb zoomable', alt: label, draggable: false, title: 'Click to preview',
        onClick: () => preview(ref.id),
      }),
      h('span', { class: 'ref-name small' }, ref.filename),
      h('span', { class: 'ref-size muted small' }, formatBytes(ref.bytes)),
      h('button', {
        type: 'button', class: 'icon-btn ref-remove', 'aria-label': `Remove ${label}`,
        onClick: () => remove(ref, label),
      }, '×'));
    li.addEventListener('dragend', () => { lastDragEndAt = Date.now(); });
    bindReorderDrag(li, ref.id, {
      list, drag, getIds: () => promptRefs(task.refs).map((r) => r.id), onReorder: (ids) => void applyOrder(ids),
    });
    return li;
  }

  /** Re-render from task.refs (call after any ref change). */
  function render() {
    clear(list);
    const refs = promptRefs(task.refs);
    if (!refs.length) {
      list.append(h('li', { class: 'ref-empty muted' }, 'No references. Upload, drop or paste images, videos or audio here.'));
      return;
    }
    const numbering = mediaNumbering(task.refs);
    refs.forEach((ref) => list.append(renderItem(ref, numbering.get(ref.id)?.label ?? '?')));
  }

  render();
  const panel = { el, upload, render };
  activePanel = panel;
  return panel;
}
