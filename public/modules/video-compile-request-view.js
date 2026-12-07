/**
 * "View request" for video tasks: POST /api/tasks/:tid/compile and show the detected mode, the
 * reference order (per media type) and, per model, the API model, readiness / error, the
 * compiled prompt text (it can differ per model: ref templates are per model), omitted
 * params and the request payload JSON.
 */
import { h, statusBadge } from './dom-helpers.js';
import { api, enc } from './api-client.js';
import { reportError, showToast } from './toast-notifications.js';
import { flushAutosave } from './task-autosave.js';
import { openModal } from './modal-dialogs.js';
import { jsonDetails } from './compile-request-view.js';
import { renderRefThumb } from './ref-media-thumb.js';
import { formatBytes } from './format-helpers.js';
import { videoCatalogModel } from './video-catalog-store.js';
import { promptRefs, frameRef, mediaNumbering, MODE_LABELS } from './video-mode-detection.js';

function renderModelSection(key, compiled) {
  const label = videoCatalogModel(key)?.label ?? key;
  const omitted = compiled.omittedParams ?? [];
  return h('section', { class: `compiled-model ${compiled.ok ? 'ok' : 'failed'}` },
    h('header', { class: 'row between' },
      h('div', {},
        h('h4', {}, label),
        h('code', { class: 'muted small' }, [compiled.apiModel, compiled.mode?.toUpperCase()].filter(Boolean).join(' · '))),
      statusBadge(compiled.ok ? 'ok' : 'error', compiled.ok ? 'Ready' : 'Will fail')),
    compiled.error ? h('p', { class: 'card-error' }, compiled.error) : null,
    compiled.compiledText !== undefined
      ? h('div', {}, h('span', { class: 'field-label' }, 'Prompt text'), h('pre', { class: 'text-block' }, compiled.compiledText ?? ''))
      : null,
    omitted.length ? h('p', { class: 'field-note' }, `Omitted parameters (not supported by this model): ${omitted.join(', ')}`) : null,
    jsonDetails('Request payload (JSON)', compiled.payload, Boolean(compiled.ok)));
}

function renderInputs(task) {
  const refs = promptRefs(task.refs);
  const numbering = mediaNumbering(task.refs);
  const frames = [['First frame', frameRef(task.refs, 'first_frame')], ['Last frame', frameRef(task.refs, 'last_frame')]]
    .filter(([, ref]) => ref);
  const rows = [
    ...refs.map((ref) => [numbering.get(ref.id)?.label ?? '?', ref]),
    ...frames,
  ];
  if (!rows.length) return h('p', { class: 'muted' }, 'No references or frames (text-to-video).');
  return h('ol', { class: 'compiled-ref-order' }, rows.map(([label, ref]) => h('li', {},
    renderRefThumb(ref, { alt: '' }),
    h('span', {}, `${label}: ${ref.filename ?? ref.id}`),
    ref.bytes ? h('small', { class: 'muted' }, ` ${formatBytes(ref.bytes)}`) : null)));
}

function renderCompiled(data, task) {
  const perModel = Object.entries(data?.perModel ?? {});
  return h('div', { class: 'stack compiled-view' },
    h('section', { class: 'row' },
      h('h4', {}, 'Mode'),
      data?.mode ? statusBadge('info', data.mode.toUpperCase()) : statusBadge('error', 'Unknown'),
      data?.mode ? h('span', { class: 'muted small' }, MODE_LABELS[data.mode] ?? '') : null),
    h('section', {}, h('h4', {}, 'References in order'), renderInputs(task)),
    perModel.length
      ? perModel.map(([key, compiled]) => renderModelSection(key, compiled ?? {}))
      : h('p', { class: 'muted' }, 'No models selected.'));
}

export async function openVideoCompileRequest(task) {
  if (!(task.models ?? []).length) {
    showToast('Select at least one model first.', 'error');
    return;
  }
  if ((await flushAutosave()) === false) return;
  try {
    const data = await api.post(`/api/tasks/${enc(task.id)}/compile`, { models: task.models });
    openModal({ title: 'Compiled video request', wide: true, content: renderCompiled(data, task) });
  } catch (err) {
    reportError(err, 'Could not compile the request');
  }
}
