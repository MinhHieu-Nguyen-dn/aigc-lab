/** Registry definition for image generation models (GET / PUT /api/catalog). */
import { h, button } from './dom-helpers.js';
import { api, asArray } from './api-client.js';
import { state, emit } from './app-state.js';
import { loadCatalog } from './navigation-controller.js';
import { reportError, showToast } from './toast-notifications.js';
import { identityFields, usd } from './model-registry-common-fields.js';

async function saveCatalog(models, refTemplate = state.catalog.refTemplate) {
  // Built from the save response: a second read could fail and leave the old list in memory.
  const saved = await api.put('/api/catalog', { models, refTemplate });
  state.catalog = { models: asArray(saved, 'models'), refTemplate: saved?.refTemplate ?? refTemplate };
  emit('catalog');
  return state.catalog.models;
}

/** Catalog-wide setting shown under the list: how reference chips compile into prompt text. */
function referenceTemplateForm() {
  const input = h('input', { type: 'text', class: 'mono', value: state.catalog.refTemplate, spellcheck: false, required: true, maxlength: 200 });
  const save = button('Save template', null, { type: 'submit' });
  async function submit() {
    if (!input.value.includes('{n}')) { showToast('The reference template must contain {n} (the image number).', 'error'); return; }
    save.disabled = true;
    try {
      await loadCatalog(); // keep models changed elsewhere since this form was drawn
      await saveCatalog(state.catalog.models, input.value);
      showToast('Reference template saved', 'success');
    } catch (err) {
      reportError(err, 'Could not save the reference template');
    } finally {
      save.disabled = false;
    }
  }
  return h('form', { class: 'registry-extra', onSubmit: (e) => { e.preventDefault(); void submit(); } },
    h('label', { class: 'field' },
      h('span', { class: 'field-label' }, 'Reference template (all image models)'),
      h('span', { class: 'row registry-inline' }, input, save),
      h('span', { class: 'field-note' }, 'How @Image chips compile into prompt text; {n} is the image number. Default: image {n}')));
}

function priceText(m) {
  const output = m.pricePerImage2k === undefined
    ? `${usd(m.pricePerImage)} per image`
    : `${usd(m.pricePerImage)} per image, ${usd(m.pricePerImage2k)} at 2K`;
  return m.inputPricePerImage ? `${output}, plus ${usd(m.inputPricePerImage)} per reference image` : output;
}

/** Request settings that differ from the API defaults. */
const optionChips = (m) => [
  ...(m.promptExtendMode ? [`Prompt extend: ${m.promptExtendMode}`] : []),
  ...(m.enableThinking === undefined ? [] : [m.enableThinking ? 'Thinking on' : 'Thinking off']),
  ...(m.forceRgba ? ['Transparent output'] : []),
  ...(m.consistentEdit ? ['Consistent edit'] : []),
];

export const imageModelType = {
  id: 'image',
  label: 'Image generation',
  noun: 'image model',
  intro: 'Models offered in image tasks; new tasks start with the default one. They use the Model Studio credentials.',
  load: async () => { await loadCatalog(); return state.catalog.models; },
  save: (models) => saveCatalog(models),
  blank: () => ({ key: '', label: '', provider: 'model-studio', apiModel: '', maxRefImages: 3, supportsNegativePrompt: false }),
  describe: (m) => ({
    ids: [['API model', m.apiModel]],
    chips: [`Up to ${m.maxRefImages} reference images`, ...(m.supportsNegativePrompt ? ['Negative prompt'] : []), ...optionChips(m)],
    price: priceText(m),
  }),
  removeBlocked: (_model, models) => (models.length > 1 ? null : 'Keep at least one image model'),
  extra: referenceTemplateForm,
  fields: [
    ...identityFields,
    { name: 'apiModel', kind: 'text', label: 'API model ID', required: true, mono: true, maxlength: 128 },
    { name: 'pricePerImage', kind: 'number', label: 'Price per image (USD, 1K)', required: true, min: 0 },
    { name: 'pricePerImage2k', kind: 'number', label: 'Price per image (USD, 2K)', min: 0, hint: 'Leave empty if 2K costs the same.' },
    { name: 'inputPricePerImage', kind: 'number', label: 'Price per reference image (USD)', min: 0, hint: 'Billed once per request. Leave empty if reference images are free.' },
    { name: 'maxRefImages', kind: 'number', label: 'Max reference images', required: true, min: 0, max: 100, step: 1 },
    { name: 'supportsNegativePrompt', kind: 'checkbox', label: 'Supports negative prompt' },
    {
      name: 'promptExtendMode', kind: 'select', label: 'Prompt extend mode',
      options: [[undefined, 'Not sent (API default)'], ['agent', 'Agent'], ['direct', 'Direct (faster)']],
      hint: 'Qwen Image 3.5 only. Sent when the task has prompt extend on.',
    },
    {
      name: 'enableThinking', kind: 'select', label: 'Thinking',
      options: [[undefined, 'Not sent (API default)'], [true, 'On'], [false, 'Off (faster)']],
      hint: 'Qwen Image 3.5 only. Sent when the task has prompt extend on.',
    },
    {
      name: 'forceRgba', kind: 'checkbox', label: 'Transparent output (RGBA)', omitWhenOff: true,
      hint: 'Qwen Image 3.5 only. Cannot be combined with consistent edit.',
    },
    {
      name: 'consistentEdit', kind: 'checkbox', label: 'Consistent edit', omitWhenOff: true,
      hint: 'Qwen Image 3.5 only. Sent when the task has reference images.',
    },
  ],
};
