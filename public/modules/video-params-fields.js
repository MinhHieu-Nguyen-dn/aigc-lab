/**
 * Video generation parameters: task type (auto / edit / extend), resolution, duration (whole
 * seconds 1–45, or smart: the model picks), slow-down of an edit's source, aspect ratio, audio, last frame, output format, seed
 * and prompt extend. Options a model does not support are left out of its request (see the
 * request view's "omitted" list). Resolution and aspect-ratio options are the union of the video
 * catalog models' `resolutions` / `aspectRatios` (no hardcoded lists); models that do not
 * support the chosen value are greyed out by the model checklist.
 * Every change saves the full `videoParams` object (the autosave merge is shallow).
 */
import { h, clear } from './dom-helpers.js';
import { state } from './app-state.js';
import { createSeedField, createPromptExtendField } from './task-params-fields.js';
import { normalizeVideoParams, optionUnion, DURATION_LIMITS, SLOW_DOWN_FACTORS, SMART_DURATION } from './video-model-eligibility.js';

const TASK_TYPE_OPTIONS = [
  ['auto', 'Auto (from frames and references)'],
  ['edit', 'Edit a reference video'],
  ['extend', 'Extend reference video(s)'],
];

/** Factor chosen when slow-down is switched on for the first time. */
const DEFAULT_SLOW_DOWN = 1.5;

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

  const taskType = h('select', {
    onChange: (e) => { update({ taskType: e.target.value }); syncDuration(); syncSlowDown(); },
  }, TASK_TYPE_OPTIONS.map(([v, label]) => h('option', { value: v, selected: v === params().taskType }, label)));

  /** Last fixed duration, restored when smart duration is switched off. */
  let fixedDuration = params().duration > 0 ? params().duration : 5;
  const durationError = h('p', { class: 'field-note error', hidden: true });
  const durationNote = h('p', { class: 'field-note', hidden: true });
  const duration = h('input', {
    type: 'number', min: DURATION_LIMITS.min, max: DURATION_LIMITS.max, step: 1, value: String(fixedDuration),
    onInput: (e) => {
      const value = Number(e.target.value);
      const valid = Number.isInteger(value) && value >= DURATION_LIMITS.min && value <= DURATION_LIMITS.max;
      durationError.hidden = valid;
      durationError.textContent = valid ? '' : `Duration must be a whole number of seconds from ${DURATION_LIMITS.min} to ${DURATION_LIMITS.max}.`;
      if (valid) { fixedDuration = value; update({ duration: value }); }
    },
  });
  const smart = h('input', {
    type: 'checkbox', checked: params().duration === SMART_DURATION,
    onChange: (e) => { update({ duration: e.target.checked ? SMART_DURATION : fixedDuration }); syncDuration(); },
  });
  /** The number input is off under smart duration and for an edit (it follows the source video). */
  function syncDuration() {
    const p = params();
    const edit = p.taskType === 'edit';
    duration.disabled = edit || p.duration === SMART_DURATION;
    smart.disabled = edit;
    durationNote.hidden = !edit && p.duration !== SMART_DURATION;
    durationNote.textContent = edit
      ? 'An edit keeps the length of the source video.'
      : 'Smart duration: the model picks the length (HappyWan); cost is known after the run.';
  }
  syncDuration();

  /** Last chosen factor, restored when slow-down is switched on again. */
  let slowFactor = params().slowDown > 1 ? params().slowDown : DEFAULT_SLOW_DOWN;
  const slowNote = h('small', { class: 'muted block' });
  const slow = h('input', {
    type: 'checkbox', checked: params().slowDown > 1,
    onChange: (e) => { update({ slowDown: e.target.checked ? slowFactor : 1 }); syncSlowDown(); },
  });
  const slowSelect = h('select', {
    'aria-label': 'Slow-down factor',
    onChange: (e) => { slowFactor = Number(e.target.value); update({ slowDown: slowFactor }); syncSlowDown(); },
  }, SLOW_DOWN_FACTORS.map((f) => h('option', { value: String(f), selected: f === slowFactor }, `${f}×`)));
  /** Only an edit has a source video to slow down. */
  function syncSlowDown() {
    const p = params();
    const edit = p.taskType === 'edit';
    slow.disabled = !edit;
    slowSelect.disabled = !edit || p.slowDown === 1;
    slowNote.textContent = !edit
      ? 'Available when the task type is Edit.'
      : p.slowDown === 1
        ? 'Gives the model more frames of fast motion. The result returns to the original speed, length and sound.'
        : `The model edits a ${p.slowDown}× slower copy, so billed seconds are multiplied by ${p.slowDown}. The result returns to the original speed, length and sound. Keep this page open until it is saved.`;
  }
  syncSlowDown();

  const audio = h('input', {
    type: 'checkbox', checked: params().audio,
    onChange: (e) => update({ audio: e.target.checked }),
  });

  const lastFrame = h('input', {
    type: 'checkbox', checked: params().returnLastFrame,
    onChange: (e) => update({ returnLastFrame: e.target.checked }),
  });
  const outputFormat = h('select', { onChange: (e) => update({ outputFormat: e.target.value }) },
    [['mp4', 'MP4'], ['mov', 'MOV (QuickTime)']].map(([v, label]) => h('option', { value: v, selected: v === params().outputFormat }, label)));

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
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Task type'), taskType,
      h('span', { class: 'field-note' }, 'Edit and extend work on @reference videos (HappyWan).')),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Resolution'), resolution),
    h('div', { class: 'field' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Duration (s)'), duration),
      h('label', { class: 'check-field' }, smart, h('span', {}, 'Smart duration')),
      durationError, durationNote),
    state.capabilities?.slowDownEdit
      ? h('div', { class: 'check-field slow-down-field' },
        h('label', { class: 'check-field' }, slow, h('span', {}, 'Slow down the source video', slowNote)), slowSelect)
      : null,
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Aspect ratio'), aspect),
    h('label', { class: 'check-field' }, audio,
      h('span', {}, 'Audio', h('small', { class: 'muted block' }, 'Generate a soundtrack (models without audio support ignore it)'))),
    h('label', { class: 'check-field' }, lastFrame,
      h('span', {}, 'Return last frame', h('small', { class: 'muted block' }, 'Also save the final frame as an image, e.g. to chain the next shot'))),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Output format'), outputFormat,
      h('span', { class: 'field-note' }, 'Models without .mov output return MP4. Some browsers (Firefox) cannot play .mov inline; download it instead.')),
    createSeedField(task, save),
    createPromptExtendField(task, save));

  return { el, renderOptions };
}
