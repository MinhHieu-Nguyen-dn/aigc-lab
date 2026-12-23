/**
 * One task row of the project share dialog: a checkbox to include the task and, once ticked,
 * that task's own field checkboxes and result picker. Runs are fetched the first time the task
 * is ticked, so opening the dialog costs no request per task.
 */
import { h, clear, loadingState } from './dom-helpers.js';
import { createShareResultPicker } from './task-share-result-picker.js';
import { taskRuns } from './task-share-dialog.js';

export const PROJECT_SHARE_FIELDS = [
  ['prompt', 'Prompt'], ['model', 'Model'], ['params', 'Params'],
  ['refs', 'References'], ['timing', 'Thời gian tạo'], ['cost', 'Cost'],
];
/** Defaults for a project link: what was asked for, not which model or what it cost. */
const DEFAULT_ON = new Set(['prompt', 'params', 'refs']);

/**
 * @param {{id: string, name: string, kind?: string}} task
 * @param {() => void} onChange — called whenever the selection of this task may have changed
 * @returns {{el: HTMLElement, task: object, included: () => boolean, ready: () => boolean,
 *   oldestSelectedAt: () => (string|null),
 *   selection: () => {taskId: string, fields: object, results: object[]}}}
 */
export function createProjectShareTaskSection(task, onChange) {
  const include = h('input', { type: 'checkbox' });
  const detail = h('div', { class: 'stack project-share-task-detail', hidden: true });
  const count = h('span', { class: 'muted small' });
  let fieldBoxes = null;
  let picker = null;
  let loading = null;
  let failed = false; // last load of this task's runs failed

  const el = h('li', { class: 'stack project-share-task' },
    h('label', { class: 'check-field project-share-task-head' },
      include,
      h('span', { class: 'share-result-model' }, task.name),
      h('span', { class: 'muted small' }, task.kind === 'video' ? 'Video' : 'Ảnh'),
      count),
    detail);

  function selectedResults() {
    return picker ? picker.selected() : [];
  }

  function refreshCount() {
    count.textContent = include.checked && picker ? `· ${selectedResults().length} kết quả` : '';
  }

  async function load() {
    failed = false;
    detail.append(loadingState());
    try {
      const runs = await taskRuns(task.id);
      fieldBoxes = PROJECT_SHARE_FIELDS.map(([key, label]) => ({ key, label, box: h('input', { type: 'checkbox', checked: DEFAULT_ON.has(key) }) }));
      picker = createShareResultPicker(runs);
      clear(detail).append(
        h('fieldset', { class: 'share-fieldset' },
          h('legend', { class: 'field-label' }, 'Nội dung'),
          h('div', { class: 'share-field-grid' },
            fieldBoxes.map(({ box, label }) => h('label', { class: 'check-field' }, box, h('span', {}, label))))),
        picker.el);
    } catch (err) {
      clear(detail).append(h('p', { class: 'field-note error' }, `Không tải được kết quả của task: ${err?.message ?? err}`));
      loading = null; // allow a retry by unticking and ticking again
      failed = true;
      return;
    }
    refreshCount();
    onChange();
  }

  include.addEventListener('change', () => {
    detail.hidden = !include.checked;
    if (include.checked && !loading) loading = load();
    refreshCount();
    onChange();
  });
  // Picker buttons set .checked without a change event; re-count after any click inside.
  detail.addEventListener('change', () => { refreshCount(); onChange(); });
  detail.addEventListener('click', () => queueMicrotask(() => { refreshCount(); onChange(); }));

  return {
    el,
    task,
    included: () => include.checked,
    ready: () => !!picker,
    failed: () => failed,
    oldestSelectedAt: () => (picker ? picker.oldestSelectedAt() : null),
    selection: () => ({
      taskId: task.id,
      fields: Object.fromEntries((fieldBoxes ?? []).map(({ key, box }) => [key, box.checked])),
      results: selectedResults(),
    }),
  };
}
