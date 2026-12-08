/**
 * Modal dialogs built on native <dialog>: generic modal, text prompt, confirm. (The image viewer is image-gallery-lightbox.js.)
 */
import { h, button } from './dom-helpers.js';

let modalCount = 0;

/** Open a modal with a title and arbitrary content. Closes on ×, Esc, or (unless turned off) backdrop click. */
export function openModal({ title, content, wide = false, onClose, dismissOnBackdrop = true }) {
  const titleId = `modal-title-${(modalCount += 1)}`;
  const dialog = h('dialog', { class: `modal${wide ? ' modal-wide' : ''}`, 'aria-labelledby': titleId });
  const close = () => { if (dialog.open) dialog.close(); };
  dialog.append(h('div', { class: 'modal-inner' },
    h('header', { class: 'modal-head' },
      h('h3', { id: titleId }, title),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onClick: close }, '×')),
    h('div', { class: 'modal-body' }, content)));
  dialog.addEventListener('close', () => { dialog.remove(); onClose?.(); });
  // The dialog element itself has no padding, so a click whose target is the dialog is a backdrop click.
  dialog.addEventListener('click', (e) => { if (dismissOnBackdrop && e.target === dialog) close(); });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, close };
}

/** Ask for a single non-empty line of text. Resolves to the trimmed value or null if cancelled. */
export function promptText({ title, label, initial = '', confirmLabel = 'Save' }) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { type: 'text', value: initial, maxlength: 200, required: true });
    const form = h('form', {
      class: 'stack',
      onSubmit: (e) => {
        e.preventDefault();
        const value = input.value.trim();
        if (!value) { input.focus(); return; }
        result = value;
        modal.close();
      },
    },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input),
    h('div', { class: 'row end' },
      button('Cancel', () => modal.close()),
      button(confirmLabel, null, { variant: 'primary', type: 'submit' })));
    const modal = openModal({ title, content: form, onClose: () => resolve(result) });
    input.select();
  });
}

/**
 * New task dialog: name plus Image / Video kind (radio group; kind cannot change later).
 * Resolves to `{ name, kind }` or null if cancelled.
 */
export function promptNewTask({ initial = '' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { type: 'text', value: initial, maxlength: 200, required: true });
    const kinds = [['image', 'Image', 'Compare image models'], ['video', 'Video', 'Compare video models (text, image, frames or references to video)']];
    const radios = kinds.map(([value, label, hint], i) => h('label', { class: 'check-field kind-option' },
      h('input', { type: 'radio', name: 'task-kind', value, checked: i === 0 }),
      h('span', {}, label, h('small', { class: 'muted block' }, hint))));
    const form = h('form', {
      class: 'stack',
      onSubmit: (e) => {
        e.preventDefault();
        const name = input.value.trim();
        if (!name) { input.focus(); return; }
        const kind = form.querySelector('input[name="task-kind"]:checked')?.value === 'video' ? 'video' : 'image';
        result = { name, kind };
        modal.close();
      },
    },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Task name'), input),
    h('fieldset', { class: 'kind-fieldset stack' },
      h('legend', { class: 'field-label' }, 'Task type'),
      radios,
      h('p', { class: 'field-note' }, 'The type cannot be changed after the task is created.')),
    h('div', { class: 'row end' },
      button('Cancel', () => modal.close()),
      button('Create', null, { variant: 'primary', type: 'submit' })));
    const modal = openModal({ title: 'New task', content: form, onClose: () => resolve(result) });
    input.select();
  });
}

/** Yes/no confirmation. Resolves true only when confirmed. */
export function confirmAction({ title, message, confirmLabel = 'Delete', danger = true }) {
  return new Promise((resolve) => {
    let result = false;
    const confirmBtn = button(confirmLabel, () => { result = true; modal.close(); }, { variant: danger ? 'danger' : 'primary' });
    const content = h('div', { class: 'stack' },
      h('p', {}, message),
      h('div', { class: 'row end' }, button('Cancel', () => modal.close()), confirmBtn));
    const modal = openModal({ title, content, onClose: () => resolve(result) });
    confirmBtn.focus();
  });
}
