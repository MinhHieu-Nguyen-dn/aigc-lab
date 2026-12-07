/**
 * Leaderboard view: per-model aggregates from GET /api/leaderboard for image or video runs,
 * scoped to all runs, the current project or the current task. The table shows results, ok,
 * errors, failure rate, rated count, likes, dislikes, like rate (with a bar), average latency
 * and average cost. Rows arrive already ranked by the server. Kind and scope survive leaving
 * and re-opening the view.
 */
import { h, clear, emptyState, loadingState } from './dom-helpers.js';
import { state } from './app-state.js';
import { api } from './api-client.js';
import { formatMs, formatCost } from './format-helpers.js';
import { usd } from './video-model-checklist.js';

const choice = { kind: 'image', scope: 'all' };
const KINDS = [['image', 'Image'], ['video', 'Video']];

const pct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : `${Math.round(Number(v) * 100)}%`);
const count = (v) => (Number.isFinite(Number(v)) ? String(v) : '—');

function scopes() {
  const project = state.projects.find((p) => p.id === state.projectId);
  const task = state.taskId ? (state.task?.id === state.taskId ? state.task : state.tasks.find((t) => t.id === state.taskId)) : null;
  return [
    { id: 'all', label: 'All projects', target: null },
    { id: 'project', label: project ? `Project: ${project.name}` : 'Current project', target: project?.id ?? null, disabled: !project },
    { id: 'task', label: task ? `Task: ${task.name}` : 'Current task', target: task?.id ?? null, disabled: !task },
  ];
}

function segmented(label, options, current, onPick) {
  return h('div', { class: 'segmented', role: 'group', 'aria-label': label }, options.map((o) => h('button', {
    type: 'button', class: `segment${o.id === current ? ' active' : ''}`, 'aria-pressed': String(o.id === current),
    disabled: Boolean(o.disabled), title: o.disabled ? `Open a ${o.id} first` : null,
    onClick: () => onPick(o.id),
  }, o.label)));
}

function likeBar(rate) {
  // null means "no rated outputs"; Number(null) would otherwise read as 0%.
  const value = rate != null && Number.isFinite(Number(rate)) ?Math.max(0, Math.min(1, Number(rate))) : null;
  return h('div', { class: 'like-rate' },
    h('div', { class: 'like-bar', role: 'img', 'aria-label': value === null ? 'No ratings' : `Like rate ${pct(value)}` },
      h('span', { class: 'like-fill', style: { width: `${value === null ? 0 : value * 100}%` } })),
    h('span', { class: 'mono small' }, pct(value)));
}

function renderTable(data) {
  const models = Array.isArray(data?.models) ? data.models : [];
  if (!models.length) return emptyState('No runs yet', 'Run some models in this scope to see how they compare.');
  const money = data.kind === 'video' ? usd : (v) => formatCost(v);
  const head = ['#', 'Model', 'Results', 'OK', 'Errors', 'Failure rate', 'Rated', '👍', '👎', 'Like rate', 'Avg latency', 'Avg cost'];
  return h('table', { class: 'catalog-table leaderboard-table' },
    h('caption', { class: 'visually-hidden' }, `${data.kind === 'video' ? 'Video' : 'Image'} model leaderboard`),
    h('thead', {}, h('tr', {}, head.map((t) => h('th', { scope: 'col', title: t === '👍' ? 'Likes' : t === '👎' ? 'Dislikes' : null }, t)))),
    h('tbody', {}, models.map((m, i) => h('tr', {},
      h('td', { class: 'num' }, String(i + 1)),
      h('th', { scope: 'row' }, m.label || m.modelKey, m.label && m.label !== m.modelKey ? h('code', { class: 'muted small block' }, m.modelKey) : null),
      h('td', { class: 'num' }, count(m.results)),
      h('td', { class: 'num' }, count(m.ok)),
      h('td', { class: 'num' }, count(m.errors)),
      h('td', { class: 'num' }, pct(m.failureRate)),
      h('td', { class: 'num' }, count(m.rated)),
      h('td', { class: 'num' }, count(m.likes)),
      h('td', { class: 'num' }, count(m.dislikes)),
      h('td', {}, likeBar(m.likeRate)),
      h('td', { class: 'num' }, m.avgLatencyMs === null || m.avgLatencyMs === undefined ? '—' : formatMs(m.avgLatencyMs)),
      h('td', { class: 'num' }, m.avgCost === null || m.avgCost === undefined ? '—' : money(m.avgCost))))));
}

export function mountLeaderboardView(main) {
  let disposed = false;
  let requestId = 0;
  const controls = h('div', { class: 'leaderboard-controls row' });
  const tableHost = h('section', { class: 'panel leaderboard-panel' });
  main.append(
    h('header', { class: 'project-header' }, h('h1', {}, 'Leaderboard'),
      h('p', { class: 'muted' }, 'Like rate is likes ÷ rated outputs; failure rate is errors ÷ results.')),
    controls, tableHost);

  function renderControls() {
    const available = scopes();
    if (available.find((s) => s.id === choice.scope)?.disabled) choice.scope = 'all';
    clear(controls).append(
      segmented('Run kind', KINDS.map(([id, label]) => ({ id, label })), choice.kind, (kind) => { choice.kind = kind; refresh(); }),
      segmented('Scope', available, choice.scope, (scope) => { choice.scope = scope; refresh(); }));
    return available.find((s) => s.id === choice.scope);
  }

  async function refresh() {
    const scope = renderControls();
    const query = new URLSearchParams({ kind: choice.kind, scope: choice.scope });
    if (scope?.target) query.set('id', scope.target);
    const mine = ++requestId;
    clear(tableHost).append(loadingState('Loading leaderboard…'));
    try {
      const data = await api.get(`/api/leaderboard?${query}`);
      if (disposed || mine !== requestId) return;
      clear(tableHost).append(renderTable({ ...data, kind: data?.kind ?? choice.kind }));
    } catch (err) {
      if (disposed || mine !== requestId) return;
      clear(tableHost).append(emptyState('Could not load the leaderboard', err?.message ?? String(err)));
    }
  }

  void refresh();
  return () => { disposed = true; };
}
