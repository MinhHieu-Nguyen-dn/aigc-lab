/**
 * Video model multi-select from the video catalog. A model that cannot run the current inputs
 * (missing mode, unsupported resolution / duration / aspect ratio, too many refs of a media type)
 * is greyed out with the reasons; if it is already selected it stays uncheckable so the user can
 * drop it. Unreleased models carry a tag but remain selectable. Each row shows the estimated
 * cost (price per second × duration, audio price when audio is on, plus billed input video
 * seconds where the model charges them) and the footer the total.
 */
import { h, clear } from './dom-helpers.js';
import { state } from './app-state.js';
import { formatCost } from './format-helpers.js';
import { detectVideoMode } from './video-mode-detection.js';
import { normalizeVideoParams, videoModelProblems, estimateVideoCost, SMART_DURATION } from './video-model-eligibility.js';
import { refVideoSeconds, onRefDurations } from './video-ref-durations.js';

export const usd = (value) => (value === null || value === undefined ? '—' : `$${formatCost(value)}`);

export function createVideoModelChecklist({ task, onChange }) {
  const el = h('fieldset', { class: 'model-list' });
  let loadError = null;

  function toggle(key, checked) {
    const selected = new Set(task.models ?? []);
    if (checked) selected.add(key); else selected.delete(key);
    onChange(state.videoCatalog.models.map((m) => m.key).filter((k) => selected.has(k)));
    render();
  }

  function renderModel(m, ctx) {
    const checked = (task.models ?? []).includes(m.key);
    const problems = ctx.mode ? videoModelProblems(m, ctx) : [];
    const blocked = problems.length > 0;
    const cost = estimateVideoCost(m, ctx.params, ctx);
    const apiModel = ctx.mode ? m.modes?.[ctx.mode] : null;
    return h('label', {
      class: `model-option${checked ? ' checked' : ''}${blocked ? (checked ? ' over-limit' : ' model-disabled') : ''}`,
      title: blocked ? problems.join('; ') : null,
    },
    h('input', {
      type: 'checkbox', checked, disabled: blocked && !checked,
      'aria-describedby': blocked ? `why-${m.key}` : null,
      onChange: (e) => toggle(m.key, e.target.checked),
    }),
    h('span', { class: 'model-main' },
      h('span', { class: 'model-name' }, m.label || m.key),
      apiModel ? h('code', { class: 'muted small' }, apiModel) : null),
    h('span', { class: 'model-tags' },
      m.unreleased ? h('span', { class: 'tag tag-unreleased' }, 'unreleased') : null,
      h('span', { class: 'tag' }, Object.keys(m.modes ?? {}).map((x) => x.toUpperCase()).join(' · ') || 'no modes'),
      ctx.params.audio && !m.supportsAudio ? h('span', { class: 'tag tag-muted' }, 'no audio') : null,
      h('span', { class: 'tag' }, cost === null ? unknownCostLabel(m, ctx) : `≈ ${usd(cost)}`)),
    blocked ? h('span', { class: 'model-warning', id: `why-${m.key}`, role: 'note' }, problems.join(' · ')) : null,
    m.note ? h('span', { class: 'model-note muted small' }, m.note) : null);
  }

  function render() {
    clear(el);
    el.append(h('legend', { class: 'field-label' }, 'Video models'));
    const models = state.videoCatalog.models;
    if (!models.length) {
      el.append(h('p', { class: loadError ? 'field-note error' : 'muted' },
        loadError ? `Could not load the video catalog: ${loadError}` : state.videoCatalog.loaded ? 'The video catalog is empty.' : 'Loading video models…'));
      return;
    }
    const params = normalizeVideoParams(task.videoParams);
    const { mode } = detectVideoMode(task.refs, params.taskType);
    const ctx = { mode, params, refs: task.refs ?? [], refVideoSeconds: refVideoSeconds(task.refs) };
    models.forEach((m) => el.append(renderModel(m, ctx)));
    const selected = models.filter((m) => (task.models ?? []).includes(m.key));
    if (!selected.length) {
      el.append(h('p', { class: 'field-note warn' }, 'Select at least one model to run.'));
      return;
    }
    const costs = selected.map((m) => estimateVideoCost(m, ctx.params, ctx));
    const known = costs.filter((c) => c !== null);
    el.append(h('p', { class: 'video-cost-total row between' },
      h('span', { class: 'field-label' }, `Estimated total (${selected.length} model${selected.length > 1 ? 's' : ''})`),
      h('strong', {}, `${usd(known.reduce((a, b) => a + b, 0))}${known.length < costs.length ? ' + unpriced' : ''}`)));
  }

  /** Why a priced model shows no estimate: smart length, or a reference video not yet measured. */
  function unknownCostLabel(m, ctx) {
    if (!m.pricePerSecond?.[ctx.params.resolution]) return 'price unknown';
    if (ctx.params.duration === SMART_DURATION && ctx.mode !== 'edit') return 'cost after run (smart length)';
    return ctx.refVideoSeconds === null ? 'measuring ref videos…' : 'price unknown';
  }

  const offDurations = onRefDurations(() => { if (el.isConnected) render(); });
  render();
  return { el, render, dispose: offDurations, setLoadError: (message) => { loadError = message; render(); } };
}
