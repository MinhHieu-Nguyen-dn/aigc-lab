/**
 * Result checklist of the task share dialog: one row per run × model result (newest run first)
 * with run time, model label and status. The latest run's successful results start checked.
 * When editing an existing link, exactly its saved results start checked instead.
 * "Chọn tất cả" / "Bỏ chọn" toggle every row.
 */
import { h, button, statusBadge } from './dom-helpers.js';
import { api, enc, asArray } from './api-client.js';
import { state } from './app-state.js';
import { formatDateTime, toEpochMs } from './format-helpers.js';

const SUCCESS_STATUSES = new Set(['ok', 'succeeded']);

/** Run history of the task: the loaded list when it belongs to this task, otherwise fetched. */
export async function taskRuns(taskId) {
  if (state.runsTaskId === taskId && !state.runsLoading) return state.runs;
  return asArray(await api.get(`/api/tasks/${enc(taskId)}/runs`), 'runs');
}

/** Runs sorted newest first (the server already does this; sorting keeps the dialog robust). */
function newestFirst(runs) {
  return [...runs].sort((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt));
}

/**
 * @param {object[]} runs — run objects as returned by GET /api/tasks/:tid/runs
 * @param {{runId: string, modelKey: string}[]} [preselected] — results checked from the start
 * @returns {{el: HTMLElement, selected: () => {runId: string, modelKey: string}[], oldestSelectedAt: () => (string|null)}}
 */
export function createShareResultPicker(runs, preselected) {
  const saved = preselected && new Set(preselected.map((r) => JSON.stringify([r.runId, r.modelKey])));
  const sorted = newestFirst(Array.isArray(runs) ? runs : []);
  const latestRunId = sorted[0]?.id;
  const rows = [];
  const list = h('ul', { class: 'share-result-list' });

  for (const run of sorted) {
    for (const result of run.results ?? []) {
      if (!result?.modelKey) continue;
      // Until its speed is restored there is no final video, so a link would show this result empty.
      const pending = Boolean(result.videos?.[0]?.restore);
      const checkbox = h('input', {
        type: 'checkbox',
        disabled: pending,
        checked: !pending && (saved
          ? saved.has(JSON.stringify([run.id, result.modelKey]))
          : run.id === latestRunId && SUCCESS_STATUSES.has(result.status)),
      });
      rows.push({ checkbox, runId: run.id, modelKey: result.modelKey, createdAt: run.createdAt });
      list.append(h('li', {},
        h('label', { class: 'check-field share-result-row' },
          checkbox,
          h('span', { class: 'share-result-model' }, result.label || result.modelKey),
          h('span', { class: 'muted small' }, formatDateTime(run.createdAt)),
          statusBadge(result.status),
          pending ? h('span', { class: 'muted small' }, 'đang chờ trả tốc độ, mở task để hoàn tất') : null)));
    }
  }

  const setAll = (checked) => rows.forEach((row) => { if (!row.checkbox.disabled) row.checkbox.checked = checked; });
  const el = h('fieldset', { class: 'share-fieldset stack' },
    h('legend', { class: 'field-label' }, 'Kết quả'),
    rows.length
      ? h('div', { class: 'row' },
        button('Chọn tất cả', () => setAll(true), { variant: 'ghost' }),
        button('Bỏ chọn', () => setAll(false), { variant: 'ghost' }))
      : null,
    rows.length ? list : h('p', { class: 'muted small' }, 'Task chưa có kết quả nào.'));

  return {
    el,
    selected: () => rows.filter((row) => row.checkbox.checked).map(({ runId, modelKey }) => ({ runId, modelKey })),
    /** Run time of the oldest checked result: its media is the first to leave storage. */
    oldestSelectedAt: () => rows.filter((row) => row.checkbox.checked && row.createdAt)
      .reduce((oldest, row) => (oldest === null || toEpochMs(row.createdAt) < toEpochMs(oldest) ? row.createdAt : oldest), null),
  };
}
