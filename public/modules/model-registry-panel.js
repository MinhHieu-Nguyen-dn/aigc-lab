/**
 * Model registry: type tabs (image, video, Aidge translation), models grouped by provider, and
 * add / edit / duplicate / delete. Every change is saved at once by sending the type's whole list.
 */
import { h, clear, button, emptyState, loadingState } from './dom-helpers.js';
import { api, asArray } from './api-client.js';
import { confirmAction } from './modal-dialogs.js';
import { reportError, showToast } from './toast-notifications.js';
import { openModelForm } from './model-registry-form.js';
import { imageModelType } from './model-registry-image-type.js';
import { videoModelType } from './model-registry-video-type.js';
import { translationModelType } from './model-registry-translation-type.js';
import { tabStrip } from './settings-tab-strip.js';

const TYPES = [imageModelType, videoModelType, translationModelType];
let selectedType = imageModelType.id;

export function createModelRegistryPanel() {
  const el = h('section', { class: 'panel stack model-registry' }, loadingState('Loading models…'));
  let providers = [];
  const lists = new Map(); // type id -> models, or an Error when loading failed

  async function load() {
    clear(el).append(loadingState('Loading models…'));
    const [providerResult, ...typeResults] = await Promise.allSettled([
      api.get('/api/model-providers'), ...TYPES.map((type) => type.load()),
    ]);
    providers = providerResult.status === 'fulfilled' ? asArray(providerResult.value, 'providers') : [];
    TYPES.forEach((type, i) => {
      const result = typeResults[i];
      lists.set(type.id, result.status === 'fulfilled' ? result.value : result.reason);
    });
    if (providerResult.status === 'rejected') reportError(providerResult.reason, 'Could not load model providers');
    render();
  }

  async function persist(type, models, message) {
    lists.set(type.id, await type.save(models));
    showToast(message, 'success');
    render();
  }

  function edit(type, models, index, seed) {
    const adding = index === -1;
    openModelForm({
      title: adding ? `Add ${type.noun}` : `Edit ${models[index].label}`,
      fields: type.fields,
      providers,
      model: seed,
      adding,
      takenKeys: models.filter((_, i) => i !== index).map((m) => m.key),
      index: adding ? models.length : index,
      onSave: (model) => persist(type, adding ? [...models, model] : models.map((m, i) => (i === index ? model : m)),
        adding ? `Added ${model.label}` : `Saved ${model.label}`),
    });
  }

  function duplicate(type, models, model) {
    const taken = new Set(models.map((m) => m.key));
    let key = `${model.key}-copy`.slice(0, 64);
    for (let n = 2; taken.has(key); n += 1) key = `${model.key.slice(0, 56)}-copy-${n}`;
    edit(type, models, -1, { ...structuredClone(model), key, label: `${model.label} copy`.slice(0, 200) });
  }

  async function remove(type, models, index) {
    const model = models[index];
    const confirmed = await confirmAction({
      title: `Delete ${model.label}?`,
      message: `"${model.key}" leaves the registry and can no longer be selected. Past runs keep their results.`,
    });
    if (!confirmed) return;
    try {
      await persist(type, models.filter((_, i) => i !== index), `Deleted ${model.label}`);
    } catch (err) {
      reportError(err, 'Could not delete the model');
    }
  }

  function row(type, models, model) {
    const index = models.indexOf(model);
    const info = type.describe(model);
    const blocked = type.removeBlocked(model, models);
    const badge = type.badge?.(model, models);
    return h('li', { class: 'registry-row' },
      h('div', { class: 'registry-name' },
        h('strong', {}, model.label),
        h('code', { class: 'muted' }, model.key),
        badge ? h('span', { class: 'badge status-info' }, badge) : null),
      h('dl', { class: 'registry-ids' }, info.ids.map(([term, value]) => [h('dt', {}, term), h('dd', {}, h('code', {}, value))])),
      h('div', { class: 'registry-facts' },
        h('div', { class: 'registry-chips' }, info.chips.map((chip) => h('span', { class: 'tag' }, chip))),
        info.price ? h('span', { class: 'small' }, info.price) : null,
        model.note ? h('span', { class: 'muted small' }, model.note) : null),
      h('div', { class: 'registry-actions' },
        button('Edit', () => edit(type, models, index, structuredClone(model)), { title: `Edit ${model.label}` }),
        button('Duplicate', () => duplicate(type, models, model), { variant: 'ghost', title: `Add a copy of ${model.label}` }),
        button('Delete', () => void remove(type, models, index), { variant: 'ghost danger', disabled: Boolean(blocked), title: blocked ?? `Delete ${model.label}` })));
  }

  function providerGroups(type, models) {
    const known = providers.length ? providers : [...new Set(models.map((m) => m.provider))].map((id) => ({ id, label: id }));
    return known.map((provider) => {
      const own = models.filter((m) => m.provider === provider.id);
      return h('section', { class: 'registry-provider' },
        h('h4', {}, provider.label, h('span', { class: 'muted small' }, ` ${own.length} ${own.length === 1 ? 'model' : 'models'}`)),
        own.length
          ? h('ul', { class: 'registry-list' }, own.map((model) => row(type, models, model)))
          : emptyState('No models from this provider yet'));
    });
  }

  function render() {
    const type = TYPES.find((t) => t.id === selectedType) ?? imageModelType;
    const models = lists.get(type.id);
    const failed = !Array.isArray(models);
    clear(el).append(
      tabStrip({
        label: 'Model types',
        tabs: TYPES.map((t) => ({ id: t.id, label: t.label, count: Array.isArray(lists.get(t.id)) ? lists.get(t.id).length : undefined })),
        selected: type.id,
        onSelect: (id) => { selectedType = id; render(); },
      }),
      h('div', { class: 'row between registry-head' },
        h('p', { class: 'muted small' }, type.intro),
        button('Add model', () => edit(type, models, -1, type.blank()), { variant: 'primary', disabled: failed })),
      ...(failed
        ? [emptyState('Could not load these models', models?.message, button('Retry', () => void load()))]
        : providerGroups(type, models)),
      ...(!failed && type.extra ? [type.extra(models, (next) => { lists.set(type.id, next); render(); })] : []));
  }

  void load();
  return el;
}
