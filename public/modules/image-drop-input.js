/**
 * One image input: a labelled box that takes a dropped or picked file and shows what is loaded.
 */
import { h, clear, button } from './dom-helpers.js';
import { formatBytes } from './format-helpers.js';

/** @param {{label: string, onFile: (file: File) => void}} opts */
export function createImageDropInput({ label, onFile }) {
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const status = h('div', { class: 'imgcheck-input-status small', 'aria-live': 'polite' });
  const element = h('div', { class: 'ref-panel imgcheck-input', role: 'group', 'aria-label': label },
    h('div', { class: 'row between' }, h('span', { class: 'field-label' }, label), button('Chọn ảnh…', () => picker.click())),
    picker, status);

  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    picker.value = ''; // so picking the same file again still fires `change`
    if (file) onFile(file);
  });
  let depth = 0; // dragenter / dragleave also fire for children
  const highlight = (on) => element.classList.toggle('drop-active', on);
  element.addEventListener('dragenter', () => { depth++; highlight(true); });
  element.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) highlight(false); });
  element.addEventListener('dragover', (e) => e.preventDefault());
  element.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    highlight(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) onFile(file);
  });

  function say(...content) { clear(status).append(...content); }
  function showEmpty() { say(h('span', { class: 'muted' }, 'Kéo thả ảnh vào đây hoặc bấm Chọn ảnh.')); }
  showEmpty();
  return {
    element,
    showEmpty,
    showLoading: (name) => say(h('span', { class: 'spinner', 'aria-hidden': 'true' }), ` Đang đọc ${name}…`),
    showError: (message) => say(h('p', { class: 'field-note error', role: 'alert' }, message)),
    showImage: ({ name, url, width, height, format, bytes }) => say(
      h('img', { src: url, alt: '', class: 'imgcheck-thumb' }),
      h('span', { class: 'imgcheck-input-name' }, h('strong', {}, name), h('span', { class: 'muted' }, `${width}×${height} · ${format} · ${formatBytes(bytes)}`))),
  };
}
