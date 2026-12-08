/**
 * Video generation parameters: resolution, duration (whole seconds 1–30), aspect ratio, audio,
 * seed and prompt extend. Resolution and aspect-ratio options are the union of the video
 * catalog models' `resolutions` / `aspectRatios` (no hardcoded lists); models that do not
 * support the chosen value are greyed out by the model checklist.
 * Every change saves the full `videoParams` object (the autosave merge is shallow).
 */
import { h, clear } from './dom-helpers.js';
import { state } from './app-state.js';
import { createSeedField, createPromptExtendField } from './task-params-fields.js';
import { normalizeVideoParams, optionUnion, DURATION_LIMITS } from './video-model-eligibility.js';

const RATIO_LABELS = { adaptive: 'Adaptive (follow input)' };

/**
 * @param {object} task  mutated in place through `save`
 * @param {(fields: object) => void} save
 * @param {() => void} onParamsChange  re-check model eligibility / cost after a change
 */
export function createVideoParamsFields(task, save, onParamsChange) {
  const params = () => normalizeVideoParams(task.videoParams);
  function update(patch) {
    save({ videoParams: { ...params(), ...patch } });
    onParamsChange();
  }

  const resolution = h('select', { onChange: (e) => update({ resolution: e.target.value }) });
  const aspect = h('select', { onChange: (e) => update({ aspectRatio: e.target.value }) });

  const durationError = h('p', { class: 'field-note error', hidden: true });
  const duration = h('input', {
    type: 'number', min: DURATION_LIMITS.min, max: DURATION_LIMITS.max, step: 1, value: String(params().duration),
    onInput: (e) => {
      const value = Number(e.target.value);
      const valid = Number.isInteger(value) && value >= DURATION_LIMITS.min && value <= DURATION_LIMITS.max;
      durationError.hidden = valid;
      durationError.textContent = valid ? '' : `Duration must be a whole number of seconds from ${DURATION_LIMITS.min} to ${DURATION_LIMITS.max}.`;
      if (valid) update({ duration: value });
    },
  });

  const audio = h('input', {
    type: 'checkbox', checked: params().audio,
    onChange: (e) => update({ audio: e.target.checked }),
  });

  function fillSelect(select, field, current, labels = {}) {
    const values = optionUnion(state.videoCatalog.models, field, current);
    clear(select).append(...values.map((v) => h('option', { value: v, selected: v === current }, labels[v] ?? v)));
  }

  /** Rebuild the select options (after the catalog loads or changes). */
  function renderOptions() {
    const p = params();
    fillSelect(resolution, 'resolutions', p.resolution);
    fillSelect(aspect, 'aspectRatios', p.aspectRatio, RATIO_LABELS);
  }
  renderOptions();

  const el = h('div', { class: 'params-grid video-params' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Resolution'), resolution),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Duration (s)'), duration, durationError),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Aspect ratio'), aspect),
    h('label', { class: 'check-field' }, audio,
      h('span', {}, 'Audio', h('small', { class: 'muted block' }, 'Generate a soundtrack (models without audio support ignore it)'))),
    createSeedField(task, save),
    createPromptExtendField(task, save));

  return { el, renderOptions };
}
