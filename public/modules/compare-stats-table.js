/**
 * Compare stats table shown above the result cards (image and video runs): one row per model
 * with status, latency, download time, estimated cost, output (count / size / duration) and
 * like / dislike counts. The fastest and the cheapest successful rows are highlighted. Columns
 * sort on header click (aria-sort). A checkbox per row picks results for focus mode.
 * In blind mode the rows show aliases and the latency / download / cost columns and the
 * highlights are hidden (they would identify the model).
 */
import { h, statusBadge } from './dom-helpers.js';
import { formatMs, formatBytes, formatCost } from './format-helpers.js';
import { ratedItems } from './run-controller.js';
import { usd } from './video-model-checklist.js';
import { pendingRestore } from './restore-speed-controller.js';

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function outputSummary(result) {
  if (pendingRestore(result)) return 'Restoring speed…';
  if (Array.isArray(result.videos) && result.videos.length) {
    const v = result.videos[0];
    return [
      result.videos.length > 1 ? `${result.videos.length} videos` : '',
      v.width && v.height ? `${v.width}×${v.height}` : '',
      num(v.durationSec) !== null ? `${num(v.durationSec).toFixed(1)} s` : '',
      v.bytes ? formatBytes(v.bytes) : '',
    ].filter(Boolean).join(' · ');
  }
  const images = Array.isArray(result.images) ? result.images : [];
  if (!images.length) return '';
  const first = images[0];
  return [`${images.length} image${images.length > 1 ? 's' : ''}`, first.width && first.height ? `${first.width}×${first.height}` : '']
    .filter(Boolean).join(' · ');
}

function rowData(result, alias, index) {
  const items = ratedItems(result);
  return {
    key: result.modelKey ?? String(index),
    order: index,
    name: alias ?? (result.label || result.modelKey),
    status: result.status ?? '',
    latency: num(result.latencyMs),
    download: num(result.downloadMs),
    cost: num(result.estCost),
    output: outputSummary(result),
    likes: items.filter((i) => i.rating === 'like').length,
    dislikes: items.filter((i) => i.rating === 'dislike').length,
  };
}

const COLUMNS = [
  { id: 'name', label: 'Model', type: 'text' },
  { id: 'status', label: 'Status', type: 'text' },
  { id: 'latency', label: 'Latency', type: 'num', blindHidden: true },
  { id: 'download', label: 'Download', type: 'num', blindHidden: true },
  { id: 'cost', label: 'Est. cost', type: 'num', blindHidden: true },
  { id: 'output', label: 'Output', type: 'text' },
  { id: 'likes', label: '👍', title: 'Likes', type: 'num' },
  { id: 'dislikes', label: '👎', title: 'Dislikes', type: 'num' },
];

/** Index of the row with the smallest positive-or-zero value among ok rows, or -1. */
function bestRow(rows, field) {
  let best = -1;
  rows.forEach((r, i) => {
    if (r.status !== 'ok' || r[field] === null) return;
    if (best < 0 || r[field] < rows[best][field]) best = i;
  });
  return rows.filter((r) => r.status === 'ok' && r[field] !== null).length > 1 ? best : -1;
}

/**
 * @returns {{el: HTMLElement, render: (opts: {run: object, arranged: {result: object, alias: string|null}[],
 *   blind: boolean, focusKeys: Set<string>, onToggleFocus: (key: string, on: boolean) => void}) => void}}
 */
export function createCompareStatsTable() {
  const el = h('div', { class: 'compare-stats-wrap' });
  let sort = { id: null, dir: 1 };
  let last = null;

  function sortRows(rows) {
    if (!sort.id) return rows;
    const col = COLUMNS.find((c) => c.id === sort.id);
    return [...rows].sort((a, b) => {
      const x = a[sort.id];
      const y = b[sort.id];
      if (x === null && y === null) return a.order - b.order;
      if (x === null) return 1; // missing values last in both directions
      if (y === null) return -1;
      const cmp = col.type === 'num' ? x - y : String(x).localeCompare(String(y));
      return cmp * sort.dir || a.order - b.order;
    });
  }

  function header(col) {
    const active = sort.id === col.id;
    return h('th', { scope: 'col', 'aria-sort': active ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none' },
      h('button', {
        type: 'button', class: 'sort-button', title: `Sort by ${col.title ?? col.label}`,
        'aria-label': `Sort by ${col.title ?? col.label}`,
        onClick: () => {
          sort = active ? { id: col.id, dir: -sort.dir } : { id: col.id, dir: 1 };
          if (last) render(last);
        },
      }, col.label, h('span', { class: 'sort-indicator', 'aria-hidden': 'true' }, active ? (sort.dir > 0 ? ' ▲' : ' ▼') : '')));
  }

  function render(opts) {
    last = opts;
    const { run, arranged, blind, focusKeys, onToggleFocus } = opts;
    const money = run.kind === 'video' ? usd : (v) => formatCost(v);
    const columns = COLUMNS.filter((c) => !(blind && c.blindHidden));
    const rows = arranged.map(({ result, alias }, i) => rowData(result, alias, i));
    const fastest = blind ? -1 : bestRow(rows, 'latency');
    const cheapest = blind ? -1 : bestRow(rows, 'cost');
    const flags = new Map(rows.map((r, i) => [r, { fastest: i === fastest, cheapest: i === cheapest }]));
    const cell = {
      latency: (r) => (r.latency === null ? '—' : formatMs(r.latency)),
      download: (r) => (r.download === null ? '—' : formatMs(r.download)),
      cost: (r) => (r.cost === null ? '—' : money(r.cost)),
      status: (r) => statusBadge(r.status),
      output: (r) => r.output || '—',
    };
    const body = sortRows(rows).map((r) => {
      const f = flags.get(r);
      return h('tr', { class: [f.fastest ? 'row-fastest' : '', f.cheapest ? 'row-cheapest' : ''].filter(Boolean).join(' ') || null },
        h('td', {}, h('input', {
          type: 'checkbox', checked: focusKeys.has(r.key), 'aria-label': `Select ${r.name} for focus mode`,
          onChange: (e) => onToggleFocus(r.key, e.target.checked),
        })),
        columns.map((c) => h(c.id === 'name' ? 'th' : 'td', c.id === 'name' ? { scope: 'row' } : { class: c.type === 'num' ? 'num' : null },
          cell[c.id] ? cell[c.id](r) : String(r[c.id]),
          c.id === 'name' && f.fastest ? h('span', { class: 'tag tag-fastest' }, 'fastest') : null,
          c.id === 'name' && f.cheapest ? h('span', { class: 'tag tag-cheapest' }, 'cheapest') : null)));
    });
    el.replaceChildren(h('table', { class: 'catalog-table compare-stats' },
      h('caption', { class: 'visually-hidden' }, 'Per-model comparison of this run'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, h('span', { title: 'Focus mode selection' }, 'Focus')), columns.map(header))),
      h('tbody', {}, body)));
  }

  return { el, render };
}
