/**
 * Results section: run history (left) and the selected run: header, inputs, compare toolbar
 * (blind mode, reveal, focus), stats table, focus panel and the result card grid (image or
 * video cards). Cards are keyed by model + alias and only re-rendered when their data changes,
 * and the stats table only when its inputs change, so polling does not reset open <details>,
 * reload media or steal keyboard focus.
 */
import { h, clear, emptyState, loadingState, statusBadge, button } from './dom-helpers.js';
import { state } from './app-state.js';
import { formatDateTime, formatElapsed } from './format-helpers.js';
import { showToast } from './toast-notifications.js';
import { renderResultCard } from './result-card.js';
import { renderVideoResultCard } from './video-result-card.js';
import { renderRunHistory, renderRunInputs } from './run-history-list.js';
import { isBlind, setBlind, arrangeResults } from './compare-blind-mode.js';
import { createCompareStatsTable } from './compare-stats-table.js';
import { createCompareFocusMode, FOCUS_MIN, FOCUS_MAX } from './compare-focus-mode.js';
import { syncUrl } from './url-routes.js';
import { restoreState } from './restore-speed-controller.js';

// One shared ticker updates every running card's elapsed timer.
setInterval(() => {
  document.querySelectorAll('.elapsed[data-since]').forEach((el) => {
    el.textContent = formatElapsed(Number(el.dataset.since));
  });
}, 200);

const isVideoResult = (run, result) => run.kind === 'video' || (Array.isArray(result.videos) && result.videos.length > 0);
const withoutRatings = (value) => JSON.stringify(value, (k, v) => (k === 'rating' ? undefined : v));

export function createRunResultsView({ onRerun }) {
  const historyList = h('ul', { class: 'run-history' });
  const detail = h('div', { class: 'run-detail' });
  const el = h('section', { class: 'results-section', 'aria-label': 'Results' },
    h('h3', { class: 'section-title' }, 'Results'),
    h('div', { class: 'results-layout' },
      h('aside', { class: 'run-history-wrap' }, h('h4', {}, 'Run history'), historyList),
      detail));

  let shownRunId = null;
  let headerHost = null;
  let toolbarHost = null;
  let grid = null;
  let cards = new Map(); // modelKey -> { json, el }
  let stats = null;
  let statsSignature = null;
  let toolbarSignature = null;
  let focus = null;
  let focusKeys = new Set();
  let focusOn = false;

  const currentRun = () => state.runs.find((r) => r.id === state.selectedRunId);

  function selectRun(runId) {
    state.selectedRunId = runId;
    syncUrl('replace', runId);
    render();
  }

  function renderHeader(run) {
    clear(headerHost).append(
      h('div', {},
        h('h4', {}, `${run.kind === 'video' ? 'Video run' : 'Run'} · ${formatDateTime(run.createdAt)}`),
        h('span', { class: 'muted small' }, `${(run.results ?? []).length} model(s)`)),
      h('div', { class: 'row' },
        statusBadge(run.status === 'done' ? 'done' : 'running'),
        button('Re-run with these inputs', () => onRerun(run), { title: 'Load this run\'s inputs back into the editor' })));
  }

  function renderToolbar() {
    const blind = isBlind();
    const n = focusKeys.size;
    const canFocus = n >= FOCUS_MIN && n <= FOCUS_MAX;
    // Rebuild only on change so polling does not move keyboard focus off the toolbar.
    const signature = `${blind}|${n}|${focusOn}`;
    if (signature === toolbarSignature) return;
    toolbarSignature = signature;
    const blindBtn = h('button', {
      type: 'button', class: 'btn', 'aria-pressed': String(blind), dataset: { toolbarId: 'blind' },
      title: 'Hide model names, API models, cost and latency; shuffle the cards',
      onClick: () => { setBlind(!blind); refresh(); },
    }, 'Blind mode');
    const focusBtn = h('button', {
      type: 'button', class: 'btn', 'aria-pressed': String(focusOn), dataset: { toolbarId: 'focus' }, disabled: !focusOn && !canFocus,
      title: canFocus || focusOn ? 'Compare the selected results large, side by side' : `Tick ${FOCUS_MIN}–${FOCUS_MAX} results in the table first`,
      onClick: () => { focusOn = !focusOn; refresh(); },
    }, `Focus (${n})`);
    const focusedId = toolbarHost.contains(document.activeElement) ? document.activeElement.dataset.toolbarId : null;
    clear(toolbarHost).append(
      h('div', { class: 'row' }, blindBtn,
        blind ? button('Reveal', () => { setBlind(false); refresh(); }, { title: 'Show the real model names again' }) : null),
      h('div', { class: 'row' },
        h('span', { class: 'muted small' }, `Pick ${FOCUS_MIN}–${FOCUS_MAX} rows to focus`), focusBtn));
    if (focusedId) toolbarHost.querySelector(`[data-toolbar-id="${focusedId}"]`)?.focus();
  }

  function toggleFocus(key, on) {
    if (on && focusKeys.size >= FOCUS_MAX) {
      showToast(`Focus mode compares at most ${FOCUS_MAX} results.`, 'error');
      statsSignature = null; // re-render to untick the box
    } else if (on) focusKeys.add(key);
    else focusKeys.delete(key);
    if (focusKeys.size < FOCUS_MIN) focusOn = false;
    refresh();
  }

  function renderStats(run, arranged) {
    const signature = JSON.stringify([run.id, run.kind, isBlind(), [...focusKeys],
      arranged.map(({ result, alias }) => [alias, result])]);
    if (signature === statsSignature) return;
    statsSignature = signature;
    stats.render({ run, arranged, blind: isBlind(), focusKeys, onToggleFocus: toggleFocus });
  }

  function renderFocus(run, arranged) {
    const chosen = focusOn ? arranged.filter(({ result }) => focusKeys.has(result.modelKey)) : [];
    focus.show(run, chosen);
    grid.hidden = focusOn && chosen.length >= FOCUS_MIN;
  }

  function renderCards(run, arranged) {
    if (!arranged.length) {
      cards = new Map();
      clear(grid).append(emptyState('No model results in this run.'));
      return;
    }
    grid.querySelector(':scope > .empty-state')?.remove();
    const next = new Map();
    const onRated = () => { const r = currentRun(); if (r) renderStats(r, arrangeResults(r)); };
    arranged.forEach(({ result, alias }, index) => {
      const key = result.modelKey ?? String(index);
      // Ratings are saved and shown by the card's own buttons; a changed rating must not rebuild the card.
      // A result waiting for its speed restore also shows that step's progress.
      const json = `${alias ?? ''}|${withoutRatings([result, restoreState(run.id, result.modelKey)])}`;
      const existing = cards.get(key);
      const render = isVideoResult(run, result) ? renderVideoResultCard : renderResultCard;
      const cardEl = existing && existing.json === json ? existing.el : render(result, run, { alias, onRated });
      if (existing && existing.el !== cardEl) existing.el.replaceWith(cardEl);
      next.set(key, { json, el: cardEl });
    });
    for (const [key, entry] of cards) if (!next.has(key)) entry.el.remove();
    cards = next;
    // Re-append in display order (moves existing nodes; no re-render).
    for (const { el: cardEl } of cards.values()) grid.append(cardEl);
  }

  /** Re-render the compare parts of the shown run (after toolbar / selection changes). */
  function refresh() {
    const run = currentRun();
    if (!run) return;
    const arranged = arrangeResults(run);
    renderToolbar();
    renderStats(run, arranged);
    renderFocus(run, arranged);
    renderCards(run, arranged);
  }

  function render() {
    renderRunHistory(historyList, state.runs, state.selectedRunId, selectRun);
    const run = currentRun();
    if (!run) {
      shownRunId = null;
      cards = new Map();
      focus?.dispose();
      clear(detail).append(state.runsLoading
        ? loadingState('Loading runs…')
        : emptyState('No run selected', 'Press Run to generate with the selected models; results appear here side by side.'));
      return;
    }
    if (run.id !== shownRunId) {
      shownRunId = run.id;
      cards = new Map();
      focusKeys = new Set();
      focusOn = false;
      statsSignature = null;
      toolbarSignature = null;
      focus?.dispose();
      headerHost = h('header', { class: 'run-header row between' });
      toolbarHost = h('div', { class: 'compare-toolbar row between', role: 'toolbar', 'aria-label': 'Compare options' });
      stats = createCompareStatsTable();
      focus = createCompareFocusMode({
        onExit: () => { focusOn = false; refresh(); },
        onRated: () => { const r = currentRun(); if (r) renderStats(r, arrangeResults(r)); },
      });
      grid = h('div', { class: 'card-grid' });
      clear(detail).append(headerHost, renderRunInputs(run), toolbarHost, stats.el, focus.el, grid);
    }
    renderHeader(run);
    refresh();
  }

  return { el, render };
}
