/**
 * Video task editor: prompt (chip editor over @references numbered per media type), negative
 * prompt, @references panel, first/last frame slots, detected mode badge (from the refs and the
 * task type), video params, a long-form structure hint for clips over 20 s, model checklist with
 * cost estimate, and the View request / Run actions. Every edit mutates the task
 * in place and is autosaved (debounced PATCH, `videoParams` sent whole).
 */
import { h, button } from './dom-helpers.js';
import { on } from './app-state.js';
import { api, enc, sortRefs } from './api-client.js';
import { reportError } from './toast-notifications.js';
import { queueTaskPatch } from './task-autosave.js';
import { createPromptChipEditor } from './prompt-chip-editor.js';
import { createVideoRefsPanel } from './video-refs-panel.js';
import { createVideoFrameSlots } from './video-frame-slots.js';
import { createVideoParamsFields } from './video-params-fields.js';
import { createVideoModelChecklist } from './video-model-checklist.js';
import { mediaFilesFrom } from './video-ref-upload.js';
import { ensureVideoCatalog, videoCatalogModel } from './video-catalog-store.js';
import { detectVideoMode, promptRefs, mediaNumbering, MODE_LABELS } from './video-mode-detection.js';
import { normalizeVideoParams } from './video-model-eligibility.js';
import { needsLongForm, hasLongFormStructure, longFormTemplate } from './video-long-form-prompt.js';

export function createVideoTaskEditorForm(task, { onRun, onCompile }) {
  const offs = [];
  const save = (fields) => {
    Object.assign(task, fields);
    queueTaskPatch(task.id, fields);
  };

  /** Reload refs only (other task fields may have unsaved local edits). */
  async function reloadRefs() {
    try {
      const fresh = await api.get(`/api/tasks/${enc(task.id)}`);
      task.refs = sortRefs(fresh?.refs);
      refsChanged();
    } catch (err) { reportError(err, 'Could not refresh references'); }
  }

  function refsChanged() {
    refsPanel.render();
    frames.render();
    promptEditor.refreshChips();
    updateMode();
    updateLongFormNote();
    models.render();
  }

  const refsPanel = createVideoRefsPanel({
    task, reloadRefs, onRefsChanged: refsChanged, onRefRemoved: (refId) => promptEditor.stripRef(refId),
  });
  const frames = createVideoFrameSlots({ task, reloadRefs, onRefsChanged: refsChanged });
  const promptEditor = createPromptChipEditor({
    value: task.prompt ?? '',
    getRefs: () => promptRefs(task.refs),
    labelFor: (refId, refs) => mediaNumbering(refs).get(refId) ?? null,
    filesFrom: mediaFilesFrom,
    onChange: (prompt) => { save({ prompt }); updateLongFormNote(); },
    onFiles: (files) => refsPanel.upload(files),
    placeholder: 'Describe the video. Type @ to reference an uploaded image, video or audio.',
    emptyText: 'No matching references. Upload images, videos or audio first.',
  });

  const negativeNote = h('p', { class: 'field-note warn', hidden: true });
  const negative = h('textarea', {
    rows: 2, value: task.negativePrompt ?? '', placeholder: 'What to avoid (optional)',
    onInput: (e) => { save({ negativePrompt: e.target.value }); updateNegativeNote(); },
  });
  function updateNegativeNote() {
    const unsupported = (task.models ?? []).map(videoCatalogModel).filter((m) => m && !m.supportsNegativePrompt);
    negativeNote.hidden = !unsupported.length;
    negativeNote.textContent = unsupported.length
      ? `Not sent to ${unsupported.map((m) => m.label || m.key).join(', ')} (no negative prompt support).`
      : '';
  }

  const modeBadge = h('span', { class: 'badge mode-badge', 'aria-live': 'polite' });
  const modeNote = h('span', { class: 'small muted' });
  const runBtn = button('Run', () => void run(), { variant: 'primary' });
  const runStatus = h('span', { class: 'small muted', role: 'status' });
  let starting = false;
  /** Preparing a slowed edit takes a while: say what is happening and block a second click. */
  async function run() {
    starting = true;
    updateActions();
    try {
      await onRun({ onProgress: (text) => { runStatus.textContent = text; } });
    } finally {
      starting = false;
      runStatus.textContent = '';
      updateActions();
    }
  }
  const compileBtn = button('View request', () => onCompile());

  const currentMode = () => detectVideoMode(task.refs, normalizeVideoParams(task.videoParams).taskType);

  const longFormNote = h('div', { class: 'field-note warn row', hidden: true },
    h('span', {}, 'Clips over 20 s (or smart length) work best in the long-form structure: summary, global setup, timed segments.'),
    button('Insert template', () => {
      const current = promptEditor.getValue();
      const next = `${current ? `${current}\n\n` : ''}${longFormTemplate(normalizeVideoParams(task.videoParams).duration)}`;
      promptEditor.setValue(next);
      save({ prompt: next });
      updateLongFormNote();
    }));
  function updateLongFormNote() {
    const { mode } = currentMode();
    longFormNote.hidden = !needsLongForm(normalizeVideoParams(task.videoParams), mode) || hasLongFormStructure(task.prompt);
  }

  function updateMode() {
    const { mode, error } = currentMode();
    modeBadge.textContent = mode ? mode.toUpperCase() : 'Conflict';
    modeBadge.className = `badge mode-badge ${mode ? 'status-info' : 'status-error'}`;
    modeNote.textContent = mode ? MODE_LABELS[mode] : error;
    modeNote.className = mode ? 'small muted' : 'small field-note error';
    updateActions();
  }

  function updateActions() {
    const none = !(task.models ?? []).length;
    const { error } = currentMode();
    runBtn.disabled = none || Boolean(error) || starting;
    compileBtn.disabled = none;
    runBtn.title = error ?? (none ? 'Select at least one model' : 'Run all selected models in parallel');
  }

  const models = createVideoModelChecklist({
    task,
    onChange: (keys) => { save({ models: keys }); updateNegativeNote(); updateActions(); },
  });
  const params = createVideoParamsFields(task, save, () => { models.render(); updateMode(); updateLongFormNote(); });

  offs.push(on('video-catalog', () => { params.renderOptions(); models.render(); updateNegativeNote(); }));
  ensureVideoCatalog().catch((err) => {
    models.setLoadError(err?.message ?? String(err));
    reportError(err, 'Could not load the video catalog');
  });
  updateMode();
  updateNegativeNote();
  updateLongFormNote();

  const el = h('div', { class: 'editor-grid' },
    h('div', { class: 'editor-main stack' },
      h('div', { class: 'row mode-row' }, h('span', { class: 'field-label' }, 'Mode'), modeBadge, modeNote),
      h('div', { class: 'field' },
        h('span', { class: 'field-label' }, 'Prompt'),
        promptEditor.el,
        h('span', { class: 'field-note' }, 'Type @ to insert a reference chip; chips compile per media type (e.g. "image 1", "video 1").'),
        longFormNote),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Negative prompt'), negative, negativeNote),
      refsPanel.el,
      h('div', { class: 'field' },
        h('span', { class: 'field-label' }, 'Frames (image-to-video)'),
        h('span', { class: 'field-note' }, 'One frame → I2V (a last frame alone needs HappyWan); first + last → KF2V. Cannot be combined with @references.'),
        frames.el)),
    h('div', { class: 'editor-side stack' },
      params.el,
      models.el,
      h('div', { class: 'row actions' }, runStatus, compileBtn, runBtn)));

  return {
    el,
    dispose: () => { offs.forEach((off) => off()); models.dispose(); promptEditor.dispose(); },
  };
}
