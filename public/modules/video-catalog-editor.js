/**
 * Video model catalog editor for Global settings: a JSON array of VideoCatalogModel entries
 * (key, label, family, modes, pricePerSecond, resolutions, durations, aspectRatios, maxRefs,
 * supportsAudio, supportsNegativePrompt, unreleased, note…). The shape is many nested fields,
 * so a validated JSON textarea is used instead of a table. The server validates again on
 * PUT /api/video-catalog and its error message is shown when it rejects the catalog.
 */
import { h, button } from './dom-helpers.js';
import { on, state } from './app-state.js';
import { reportError, showToast } from './toast-notifications.js';
import { ensureVideoCatalog, saveVideoCatalog } from './video-catalog-store.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Light client-side shape check; returns an error message or null. */
export function checkVideoCatalog(models) {
  if (!Array.isArray(models)) return 'The catalog must be a JSON array of models.';
  const keys = new Set();
  for (const [i, m] of models.entries()) {
    const where = `Model #${i + 1}`;
    if (!isObject(m)) return `${where} must be an object.`;
    if (typeof m.key !== 'string' || !m.key.trim()) return `${where} needs a non-empty "key".`;
    if (keys.has(m.key)) return `Duplicate key "${m.key}".`;
    keys.add(m.key);
    if (!isObject(m.modes) || !Object.keys(m.modes).length) return `${m.key}: "modes" must map at least one of t2v/i2v/kf2v/r2v to an API model.`;
    if (!isObject(m.pricePerSecond)) return `${m.key}: "pricePerSecond" must be an object keyed by resolution.`;
    if (!Array.isArray(m.resolutions) || !m.resolutions.length) return `${m.key}: "resolutions" must be a non-empty array.`;
    if (!Array.isArray(m.aspectRatios) || !m.aspectRatios.length) return `${m.key}: "aspectRatios" must be a non-empty array.`;
    if (!isObject(m.durations) || !Number.isInteger(m.durations.min) || !Number.isInteger(m.durations.max) || m.durations.min > m.durations.max) {
      return `${m.key}: "durations" must be {min, max} whole seconds with min ≤ max.`;
    }
    if (!isObject(m.maxRefs)) return `${m.key}: "maxRefs" must be {image, video, audio}.`;
  }
  return null;
}

export function createVideoCatalogEditor() {
  const area = h('textarea', {
    class: 'mono video-catalog-json', rows: 18, spellcheck: false, 'aria-label': 'Video catalog JSON',
    onInput: () => { error.hidden = true; },
  });
  const error = h('p', { class: 'field-note error', role: 'alert', hidden: true });
  let dirty = false;
  area.addEventListener('input', () => { dirty = true; });

  function fill() {
    if (dirty) return; // never overwrite unsaved edits
    area.value = JSON.stringify(state.videoCatalog.models, null, 2);
  }

  async function save() {
    let models;
    try { models = JSON.parse(area.value); } catch (err) {
      error.textContent = `Invalid JSON: ${err.message}`;
      error.hidden = false;
      return;
    }
    const problem = checkVideoCatalog(models);
    if (problem) { error.textContent = problem; error.hidden = false; return; }
    saveBtn.disabled = true;
    try {
      await saveVideoCatalog(models);
      dirty = false;
      fill();
      showToast('Video catalog saved', 'success');
    } catch (err) {
      reportError(err, 'Could not save the video catalog');
    } finally {
      saveBtn.disabled = false;
    }
  }

  const saveBtn = button('Save video catalog', () => void save(), { variant: 'primary' });
  const resetBtn = button('Discard edits', () => { dirty = false; error.hidden = true; fill(); });
  const off = on('video-catalog', fill);
  ensureVideoCatalog({ force: true }).catch((err) => reportError(err, 'Could not load the video catalog'));
  fill();

  const el = h('div', { class: 'stack' },
    h('p', { class: 'muted small' },
      'One entry per model. "modes" maps t2v / i2v / kf2v / r2v to the API model id; prices are per second of output per resolution.'),
    area, error,
    h('div', { class: 'row actions' }, resetBtn, saveBtn));
  return { el, dispose: off };
}
