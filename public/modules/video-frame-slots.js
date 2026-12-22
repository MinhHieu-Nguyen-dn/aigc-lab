/**
 * First frame / Last frame slots of a video task. Each slot holds at most one image uploaded
 * with role "first_frame" / "last_frame" (the server replaces an existing one); remove deletes it.
 * Filling a slot switches the detected mode to I2V / KF2V. Clicking a frame opens the media viewer
 * over the filled frames (first, then last).
 */
import { h, clear, button } from './dom-helpers.js';
import { api, enc } from './api-client.js';
import { reportError } from './toast-notifications.js';
import { dragHasFiles } from './ref-upload.js';
import { uploadVideoRefFiles, mediaFilesFrom, FRAME_ACCEPT } from './video-ref-upload.js';
import { openMediaLightbox, mediaCaption } from './media-lightbox.js';
import { frameRef } from './video-mode-detection.js';

const SLOTS = [
  { role: 'first_frame', title: 'First frame' },
  { role: 'last_frame', title: 'Last frame' },
];

/** @param {{task: object, reloadRefs: () => Promise<void>, onRefsChanged: () => void}} opts */
export function createVideoFrameSlots({ task, reloadRefs, onRefsChanged }) {
  const el = h('div', { class: 'frame-slots' });
  const busy = new Set();

  async function upload(role, files) {
    const file = files[0];
    if (!file || busy.has(role)) return;
    busy.add(role);
    render();
    try {
      if (await uploadVideoRefFiles(task.id, [file], role)) await reloadRefs();
    } finally {
      busy.delete(role);
      render();
    }
  }

  async function remove(ref) {
    try {
      await api.del(`/api/tasks/${enc(task.id)}/refs/${enc(ref.id)}`);
      task.refs = task.refs.filter((r) => r.id !== ref.id);
      onRefsChanged();
    } catch (err) { reportError(err, 'Could not remove the frame'); }
  }

  /** Open the viewer over the filled frame slots, starting at `role`. */
  function preview(role) {
    const filled = SLOTS.map((slot) => ({ ...slot, ref: frameRef(task.refs, slot.role) })).filter((s) => s.ref?.url);
    const items = filled.map(({ title, ref }) => ({
      url: ref.url, kind: 'image', filename: ref.filename, title, caption: mediaCaption(ref.filename, ref.bytes),
    }));
    openMediaLightbox({ items, index: Math.max(filled.findIndex((s) => s.role === role), 0) });
  }

  function renderSlot({ role, title }) {
    const ref = frameRef(task.refs, role);
    const input = h('input', {
      type: 'file', accept: FRAME_ACCEPT, hidden: true,
      onChange: (e) => { const files = [...e.target.files]; e.target.value = ''; void upload(role, files); },
    });
    const slot = h('section', { class: `frame-slot${ref ? ' filled' : ''}${busy.has(role) ? ' busy' : ''}`, 'aria-label': title },
      h('span', { class: 'field-label' }, title),
      ref
        ? h('img', {
          src: ref.url, alt: title, class: 'zoomable', title: 'Click to enlarge',
          onClick: () => preview(role),
        })
        : h('span', { class: 'frame-empty muted small' }, busy.has(role) ? 'Uploading…' : 'Drop an image or'),
      h('div', { class: 'row' },
        button(ref ? 'Replace' : 'Upload', () => input.click(), { disabled: busy.has(role) }),
        ref ? button('Remove', () => void remove(ref), { variant: 'ghost danger' }) : null),
      input);
    slot.addEventListener('dragover', (e) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      slot.classList.add('drop-active');
    });
    slot.addEventListener('dragleave', (e) => { if (!slot.contains(e.relatedTarget)) slot.classList.remove('drop-active'); });
    slot.addEventListener('drop', (e) => {
      slot.classList.remove('drop-active');
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      void upload(role, mediaFilesFrom(e.dataTransfer));
    });
    return slot;
  }

  function render() {
    clear(el).append(...SLOTS.map(renderSlot));
  }

  render();
  return { el, render };
}
