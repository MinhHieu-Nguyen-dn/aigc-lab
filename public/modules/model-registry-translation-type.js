/**
 * Registry definition for Aidge translation operations (GET / PUT /api/translation-catalog).
 * The first model of each kind is the default of that translation tool.
 */
import { api, asArray } from './api-client.js';
import { identityFields } from './model-registry-common-fields.js';

const URL = '/api/translation-catalog';
const KIND_LABELS = { image: 'Image translation', video: 'Video translation' };

export const translationModelType = {
  id: 'translation',
  label: 'Aidge translation',
  noun: 'translation model',
  intro: 'Operations offered in the translation tools. They use the Aidge endpoint and key. An added operation must take the same parameters and return the same response shape as the built-in one; cost estimates keep the built-in rates.',
  load: async () => asArray(await api.get(URL), 'models'),
  save: async (models) => asArray(await api.put(URL, { models }), 'models'),
  blank: () => ({ key: '', label: '', provider: 'model-studio', kind: 'image', action: '' }),
  describe: (m) => ({ ids: [['Aidge action', m.action]], chips: [KIND_LABELS[m.kind] ?? m.kind], price: '' }),
  badge: (model, models) => (models.find((m) => m.kind === model.kind) === model ? 'Default' : null),
  removeBlocked: (model, models) => (models.filter((m) => m.kind === model.kind).length > 1
    ? null : `Keep at least one ${model.kind} translation model`),
  fields: [
    ...identityFields,
    { name: 'kind', kind: 'select', label: 'Used by', options: Object.entries(KIND_LABELS) },
    {
      name: 'action', kind: 'text', label: 'Aidge action', required: true, mono: true,
      pattern: '[A-Za-z][A-Za-z0-9]{0,63}', hint: 'The API operation name, for example ImageTranslationPro.',
    },
    { name: 'note', kind: 'textarea', label: 'Note', maxlength: 500 },
  ],
};
