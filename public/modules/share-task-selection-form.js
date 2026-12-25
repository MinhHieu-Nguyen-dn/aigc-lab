/**
 * Task list of a multi-task share link, used both to create a project link and to edit the content
 * of an existing link: one section per task (own fields and results), a running total, and the
 * same limits the Worker enforces (MAX_SHARED_TASKS, MAX_SHARED_RESULTS, MAX_PROJECT_SHARED_RESULTS).
 */
import { h, emptyState } from './dom-helpers.js';
import { toEpochMs } from './format-helpers.js';
import { createProjectShareTaskSection } from './project-share-task-section.js';

const MAX_TASKS = 20;
const MAX_RESULTS_PER_TASK = 50;
const MAX_RESULTS_PER_LINK = 200;

/** First limit the selection breaks, as a message, or '' when it is within every limit. */
function limitProblem(picked) {
  if (picked.length > MAX_TASKS) return `Mỗi link tối đa ${MAX_TASKS} task (đang chọn ${picked.length}).`;
  const heavy = picked.find((s) => s.selection().results.length > MAX_RESULTS_PER_TASK);
  if (heavy) return `Task "${heavy.task.name}" chọn quá ${MAX_RESULTS_PER_TASK} kết quả.`;
  const total = picked.reduce((n, s) => n + s.selection().results.length, 0);
  if (total > MAX_RESULTS_PER_LINK) return `Mỗi link tối đa ${MAX_RESULTS_PER_LINK} kết quả (đang chọn ${total}).`;
  return '';
}

/**
 * @param {{tasks: object[], presets?: {taskId: string, fields: object, results: object[]}[], onChange?: () => void}} opts
 *   — `presets` are the tasks ticked from the start, with their saved fields and results
 * @returns {{el: HTMLElement, refresh: () => void, submittable: () => boolean, oldestSelectedAt: () => (string|null),
 *   validate: () => ({error: string}|{tasks: object[]})}}
 */
export function createShareTaskSelectionForm({ tasks, presets = [], onChange }) {
  const presetByTask = new Map(presets.map((preset) => [preset.taskId, preset]));
  const summary = h('p', { class: 'muted small project-share-summary' });
  const sections = tasks.map((task) => createProjectShareTaskSection(task, refresh, presetByTask.get(task.id)));
  const picked = () => sections.filter((s) => s.included());

  const el = h('div', { class: 'stack' },
    tasks.length
      ? h('fieldset', { class: 'share-fieldset stack' },
        h('legend', { class: 'field-label' }, 'Task'),
        h('p', { class: 'field-note' }, 'Tick task cần chia sẻ, rồi chọn nội dung và kết quả của từng task.'),
        h('ul', { class: 'project-share-task-list' }, sections.map((s) => s.el)))
      : emptyState('Project chưa có task', 'Tạo task trước khi chia sẻ.'),
    summary);

  /** Rewrites the running total and tells the owner that the selection may have changed. */
  function refresh() {
    const current = picked();
    const total = current.reduce((n, s) => n + s.selection().results.length, 0);
    summary.textContent = `Đã chọn ${current.length}/${MAX_TASKS} task · ${total}/${MAX_RESULTS_PER_LINK} kết quả`;
    summary.classList.toggle('error', !!limitProblem(current));
    onChange?.();
  }

  /** The request's `tasks`, or the reason the selection cannot be sent yet. */
  function validate() {
    const current = picked();
    if (!current.length) return { error: 'Chọn ít nhất một task để chia sẻ.' };
    const broken = current.find((s) => s.failed());
    if (broken) return { error: `Không tải được kết quả của task "${broken.task.name}". Bỏ chọn rồi chọn lại task để thử lại.` };
    if (current.some((s) => !s.ready())) return { error: 'Đang tải kết quả của task, thử lại sau giây lát.' };
    const problem = limitProblem(current);
    if (problem) return { error: problem };
    const selections = current.map((s) => s.selection());
    const empty = selections.findIndex((sel) => !sel.results.length && !Object.values(sel.fields).some(Boolean));
    if (empty >= 0) return { error: `Task "${current[empty].task.name}": chọn ít nhất một nội dung hoặc một kết quả.` };
    return { tasks: selections };
  }

  return {
    el,
    refresh,
    validate,
    submittable: () => picked().length > 0 && !limitProblem(picked()),
    /** Run time of the oldest result picked in any ticked task, for the media warning. */
    oldestSelectedAt: () => picked().map((s) => s.oldestSelectedAt()).filter(Boolean)
      .reduce((oldest, at) => (oldest === null || toEpochMs(at) < toEpochMs(oldest) ? at : oldest), null),
  };
}
