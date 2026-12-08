/**
 * "Model" select for the translation compose forms. Each picker fetches GET /api/translation-catalog
 * when it is created (once per view mount), so models added in Global settings show up without a
 * page reload. Until the catalog arrives, or when it cannot be loaded, `value()` is '' and the form
 * omits `model`, letting the server use the first model of that kind.
 */
import { h } from './dom-helpers.js';
import { api, asArray } from './api-client.js';

/** Catalog entries of one kind with the fields the picker needs. */
export function translationModelsOfKind(catalog, kind) {
  return asArray(catalog, 'models').filter((m) => m && m.kind === kind && typeof m.key === 'string' && m.key);
}

/** The remembered key when it still exists, otherwise the first model ('' when there is none). */
export function pickTranslationModelKey(models, remembered) {
  return models.some((m) => m.key === remembered) ? remembered : models[0]?.key ?? '';
}

/**
 * @param {{id: string, kind: 'image'|'video', initial?: string, onChange?: (key: string) => void}} opts
 *   `initial` is the key remembered from an earlier mount; `onChange` receives the effective key,
 *   including the fallback chosen when the remembered model was removed from the catalog.
 * @returns {{field: HTMLElement, value: () => string}}
 */
export function createTranslationModelPicker({ id, kind, initial = '', onChange }) {
  let models = [];
  const hintId = `${id}-hint`;
  const select = h('select', { id, disabled: true, 'aria-describedby': hintId, onChange: () => { describe(); onChange?.(select.value); } },
    h('option', { value: '' }, 'Loading models…'));
  const hint = h('p', { class: 'field-note tl-model-hint', id: hintId });
  const field = h('div', { class: 'field tl-model-field' }, h('label', { class: 'field-label', for: id }, 'Model'), select, hint);

  /** Show the Aidge operation and the optional note of the selected model under the select. */
  function describe() {
    const model = models.find((m) => m.key === select.value);
    hint.classList.remove('warn');
    hint.replaceChildren(...(model ? [
      h('span', {}, 'Aidge operation ', h('code', {}, model.action ?? '—')),
      // replaceChildren() would print a null entry as the text "null", so drop it.
      model.note ? h('span', { class: 'tl-model-note' }, model.note) : null,
    ].filter(Boolean) : []));
  }

  /** Leave the select disabled and explain that the server default will be used. */
  function fallBack(text) {
    models = [];
    select.replaceChildren(h('option', { value: '' }, 'Server default'));
    select.disabled = true;
    hint.classList.add('warn');
    hint.textContent = text;
  }

  api.get('/api/translation-catalog').then((catalog) => {
    models = translationModelsOfKind(catalog, kind);
    if (!models.length) { fallBack(`No ${kind} translation models are configured; the server default will be used.`); return; }
    select.replaceChildren(...models.map((m) => h('option', { value: m.key, title: m.action ? `Aidge operation ${m.action}` : null }, m.label || m.key)));
    select.value = pickTranslationModelKey(models, initial);
    select.disabled = false;
    describe();
    if (select.value !== initial) onChange?.(select.value);
  }).catch((err) => {
    fallBack(`Could not load the model list (${err?.message ?? 'unknown error'}); the server default will be used.`);
  });

  return { field, value: () => (select.disabled ? '' : select.value) };
}
