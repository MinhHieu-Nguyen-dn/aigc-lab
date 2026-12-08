/**
 * Add / edit dialog for one registry model, built from the type's field descriptors. Properties
 * without a field are carried over untouched. Native input validation runs first; the server
 * validates the whole list again and its message is shown inside the dialog.
 */
import { h, button } from './dom-helpers.js';
import { openModal } from './modal-dialogs.js';
import { createField } from './model-registry-form-fields.js';

/** "models[3].durations.max must be…" -> "durations.max must be…" when it is the edited model. */
export function readableError(message, index) {
  return String(message).replace(new RegExp(`^models\\[${index}\\]\\.?\\s*`), '');
}

export function openModelForm({ title, fields, providers, model, adding, takenKeys, index, onSave }) {
  const controls = fields.map((field) => createField(field, model, { providers, adding }));
  const error = h('p', { class: 'field-note error registry-form-error', role: 'alert', hidden: true });
  const saveBtn = button(adding ? 'Add model' : 'Save model', null, { variant: 'primary', type: 'submit' });

  const fail = (message) => { error.textContent = message; error.hidden = false; };

  async function submit() {
    error.hidden = true;
    const next = structuredClone(model);
    for (const control of controls) {
      const problem = control.problem?.();
      if (problem) return fail(problem);
      const value = control.read();
      if (value === undefined) delete next[control.name];
      else next[control.name] = value;
    }
    if (takenKeys.includes(next.key)) return fail(`The key "${next.key}" is already used by another model.`);
    saveBtn.disabled = true;
    try {
      await onSave(next);
      modal.close();
    } catch (err) {
      fail(readableError(err?.message ?? err, index));
    } finally {
      saveBtn.disabled = false;
    }
  }

  const form = h('form', { class: 'registry-form', onSubmit: (e) => { e.preventDefault(); void submit(); } },
    controls.map((control) => control.el),
    h('div', { class: 'registry-form-footer' },
      error,
      h('div', { class: 'row end' }, button('Cancel', () => modal.close()), saveBtn)));
  const modal = openModal({ title, content: form, dismissOnBackdrop: false });
  modal.dialog.classList.add('registry-modal');
  return modal;
}
