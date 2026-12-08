/**
 * Shared building blocks for the Aidge translation tools: cached key status + language lists,
 * the "not configured" banner, language selects, status pills, error cards, money formatting,
 * local-vs-remote media URL resolution and the elapsed-time ticker for running jobs.
 */
import { selectSettingsTab } from './settings-tab-state.js';
import { h, button } from './dom-helpers.js';
import { api } from './api-client.js';
import { openSettings } from './navigation-controller.js';
import { renderRequestDetails } from './request-details.js';
import { formatElapsed, toEpochMs } from './format-helpers.js';

let statusPromise = null;
let languagesPromise = null;

/** GET /api/aidge/credentials once per change; the settings form invalidates it after edits. */
export function getAidgeStatus() {
  statusPromise ??= api.get('/api/aidge/credentials').catch((err) => { statusPromise = null; throw err; });
  return statusPromise;
}

export function invalidateAidgeStatus() {
  statusPromise = null;
}

/** Supported languages per tool; cached for the session (a failed load is retried next time). */
export function loadAidgeLanguages() {
  languagesPromise ??= api.get('/api/aidge/languages').catch((err) => { languagesPromise = null; throw err; });
  return languagesPromise;
}

/** Fill `host` with a warning banner when no Aidge key is configured (stored or env). */
export async function renderNotConfiguredBanner(host) {
  let status = null;
  try { status = await getAidgeStatus(); } catch { return; /* the submit error explains it */ }
  if (status?.hasKey) { host.replaceChildren(); return; }
  host.replaceChildren(h('div', { class: 'tl-banner', role: 'alert' },
    h('span', { class: 'tl-banner-icon', 'aria-hidden': 'true' }, '!'),
    h('div', { class: 'tl-banner-text' },
      h('strong', {}, 'Aidge API key not configured'),
      h('span', { class: 'muted small' }, 'Add your Aidge key in Global settings (or set AIDGE_API_KEY) before translating.')),
    button('Open Global settings', () => { selectSettingsTab('credentials'); void openSettings(); }, { variant: 'primary' })));
}

/** code -> label lookup over any number of `{code,label}` lists. */
export function languageLabeler(...lists) {
  const map = new Map();
  for (const list of lists) for (const lang of list ?? []) if (lang?.code) map.set(lang.code, lang.label ?? lang.code);
  return (code) => (code ? map.get(code) ?? code : '—');
}

/**
 * Labelled <select> of languages. `setOptions(list, placeholder?)` rebuilds the options and keeps
 * the current value when it is still offered.
 */
export function languageSelect({ id, label, onChange }) {
  const select = h('select', { id, onChange: () => onChange?.(select.value) });
  const field = h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, label), select);
  function setOptions(list, placeholder) {
    const keep = select.value;
    select.replaceChildren(
      placeholder ? h('option', { value: '' }, placeholder) : null,
      ...(list ?? []).map((lang) => h('option', { value: lang.code }, lang.label ?? lang.code)),
    );
    if ([...select.options].some((o) => o.value === keep)) select.value = keep;
  }
  return { field, select, setOptions };
}

const STATUS_TEXT = { running: 'Running', done: 'Done', error: 'Failed' };

/** Status pill with a leading dot (pulsing while running). */
export function statusPill(status) {
  return h('span', { class: `badge tl-pill status-${status}` },
    h('span', { class: 'tl-pill-dot', 'aria-hidden': 'true' }), STATUS_TEXT[status] ?? status);
}

/** "$0.013" style amount; null for unknown values. */
export function formatUsd(value, digits = 3) {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return null;
  return `$${n.toFixed(n !== 0 && n < 0.01 ? 4 : digits)}`;
}

/** Prefer the downloaded local file; fall back to the upstream URL (expires after 7 days). */
export function resolveMedia(localUrl, remoteUrl) {
  if (localUrl) return { url: localUrl, remote: false };
  // Upstream-provided URLs are only used when they are plain http(s), never javascript:/data: etc.
  if (remoteUrl && isHttpUrl(remoteUrl)) return { url: remoteUrl, remote: true };
  return null;
}

export function remoteLinkNote() {
  return h('p', { class: 'field-note warn' }, 'Local copy unavailable — showing the Aidge link, which expires 7 days after the job.');
}

/** Error card with the Aidge error code and message. */
export function jobErrorCard(job) {
  const code = job?.error?.code;
  const message = job?.error?.message ?? 'The translation failed without an error message.';
  return h('div', { class: 'tl-error-card', role: 'alert' },
    h('div', { class: 'row' }, h('strong', {}, 'Translation failed'), code ? h('code', { class: 'tl-error-code' }, code) : null),
    h('p', {}, message));
}

/** Collapsible JSON of the upstream request (key hidden by the server). */
export function jobRequestDetails(job) {
  return job?.request ? renderRequestDetails({ request: job.request }) : null;
}

/** Label/value list; entries with an empty value are skipped. */
export function metricsList(entries) {
  return h('dl', { class: 'metrics' }, entries.filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

/** Readable usage: numbers / strings as-is, objects as "key: value" pairs. */
export function formatUsage(usage) {
  if (usage === null || usage === undefined) return null;
  if (typeof usage !== 'object') return String(usage);
  const parts = Object.entries(usage).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => `${k}: ${v}`);
  return parts.length ? parts.join(' · ') : null;
}

/** Live "elapsed" text for every `[data-since]` element in `root`; returns a stop function. */
export function startElapsedTicker(root) {
  const tick = () => root.querySelectorAll('[data-since]').forEach((el) => {
    el.textContent = formatElapsed(toEpochMs(Number(el.dataset.since)));
  });
  tick();
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}

/** Accessible on/off switch: a real checkbox (role=switch) styled as a toggle. */
export function switchField({ checked, label, hint, onChange }) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked, onChange: () => onChange(input.checked) });
  return h('label', { class: 'tl-switch' }, input, h('span', { class: 'tl-switch-track', 'aria-hidden': 'true' }),
    h('span', { class: 'tl-switch-text' }, h('span', {}, label), hint ? h('span', { class: 'field-note' }, hint) : null));
}

/** Basic http(s) URL check used to enable the submit buttons. */
export function isHttpUrl(value) {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
}
