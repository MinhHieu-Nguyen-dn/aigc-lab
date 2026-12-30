/**
 * Per-model result card: images (lightbox, download, image check tools), status, latency, HTTP status,
 * request id, actual size, file size, image count, seed, rewritten prompt, est. cost,
 * raw usage JSON, error text, omitted params and the collapsible API request.
 * Blind mode (`alias` set) shows the alias instead of the model and hides the API model,
 * latency, download time, cost, usage and API request (they identify the model).
 */
import { h, statusBadge } from './dom-helpers.js';
import { formatMs, formatBytes, formatCost, formatElapsed, toEpochMs } from './format-helpers.js';
import { openImageGallery } from './image-gallery-lightbox.js';
import { jsonDetails } from './compile-request-view.js';
import { renderRequestDetails, requestOf } from './request-details.js';
import { renderRatingButtons } from './image-rating-buttons.js';
import { recordRating } from './run-controller.js';
import { openInPixelDiff, openInTransparencyCheck, referenceSources } from './image-check-sources.js';

const ACTIVE_STATUSES = new Set(['pending', 'running']);

/** Metric labels that reveal the model (hidden in blind mode). */
export const BLIND_HIDDEN_METRICS = new Set(['Latency', 'Submit latency', 'Download', 'Est. cost']);

function renderImages(result, run, { alias, onRated }) {
  const images = Array.isArray(result.images) ? result.images : [];
  if (!images.length) return null;
  const items = images.map((img, i) => {
    const dims = img.width && img.height ? `${img.width}×${img.height}` : '';
    return {
      url: img.url, image: img, runId: run.id, modelKey: result.modelKey, index: i,
      title: `${alias ?? (result.label || result.modelKey)} · image ${i + 1}`, requestInfo: alias ? null : requestOf(result),
      caption: [dims, img.bytes ? formatBytes(img.bytes) : ''].filter(Boolean).join(' · '),
    };
  });
  const onGalleryRated = (item, rating) => { recordRating(item.runId, item.modelKey, item.index, rating); onRated?.(); };
  return h('div', { class: `card-images count-${Math.min(images.length, 4)}` }, images.map((img, i) => {
    const { title, caption } = items[i];
    return h('figure', { class: 'card-image' },
      h('button', {
        type: 'button', class: 'image-button', title: 'Click to enlarge',
        onClick: () => openImageGallery({ items, index: i, onRated: onGalleryRated }),
      },
        h('img', { src: img.url, alt: title, loading: 'lazy' })),
      h('figcaption', { class: 'row between small' },
        h('span', { class: 'muted' }, caption),
        h('span', { class: 'row' },
          renderRatingButtons({
            runId: run.id, modelKey: result.modelKey, index: i, image: img,
            onRated: (rating) => { recordRating(run.id, result.modelKey, i, rating); onRated?.(); },
          }),
          h('a', { href: img.url, download: img.url.split('/').pop() || 'image.png' }, 'Download'))),
      h('div', { class: 'row small card-image-tools' },
        h('button', { type: 'button', onClick: () => void openInTransparencyCheck({ name: title, url: img.url }) }, 'Kiểm tra trong suốt'),
        h('button', { type: 'button', onClick: () => void openInPixelDiff({ name: title, url: img.url }, referenceSources(run.inputs?.refs)) }, 'So pixel')));
  }));
}

function renderMetrics(result, blind) {
  const images = Array.isArray(result.images) ? result.images : [];
  const sizes = [...new Set(images.filter((i) => i.width && i.height).map((i) => `${i.width}×${i.height}`))].join(', ');
  const totalBytes = images.reduce((sum, i) => sum + (Number(i.bytes) || 0), 0);
  const rows = [
    ['Latency', formatMs(result.latencyMs)],
    ['Download', result.downloadMs !== undefined && result.downloadMs !== null ? formatMs(result.downloadMs) : null],
    ['HTTP status', result.httpStatus],
    ['Request ID', result.requestId],
    ['Actual size', sizes || null],
    ['File size', images.length ? `${formatBytes(totalBytes)}${images.length > 1 ? ' total' : ''}` : null],
    ['Images', result.imageCount ?? images.length],
    ['Seed', result.seed],
    ['Rewrite status', result.rewriteStatus],
    ['Est. cost', result.estCost !== undefined && result.estCost !== null ? formatCost(result.estCost) : null],
  ];
  return h('dl', { class: 'metrics' }, rows
    .filter(([k, v]) => v !== null && v !== undefined && v !== '' && !(blind && BLIND_HIDDEN_METRICS.has(k)))
    .flatMap(([k, v]) => [h('dt', {}, k), h('dd', { class: k === 'Request ID' ? 'mono' : '' }, String(v))]));
}

/**
 * Everything a result shows below its images: metrics, omitted params, rewritten prompt and
 * the raw usage / payload JSON. Shared by the run card and the history image detail.
 */
export function renderResultDetails(result, { blind = false } = {}) {
  const omitted = result.omittedParams ?? [];
  return [
    ACTIVE_STATUSES.has(result.status) ? null : renderMetrics(result, blind),
    omitted.length ? h('p', { class: 'field-note' }, `Omitted params (not supported by this model): ${omitted.join(', ')}`) : null,
    result.rewrittenPrompt
      ? h('div', { class: 'rewritten' },
        h('span', { class: 'field-label' }, `Rewritten prompt${result.rewriteStatus ? ` (${result.rewriteStatus})` : ''}`),
        h('p', { class: 'text-block' }, result.rewrittenPrompt))
      : null,
    blind ? null : jsonDetails('Raw usage JSON', result.usage),
    blind ? null : renderRequestDetails(result),
  ];
}

/**
 * Render one card. `run` supplies id (ratings) and createdAt (running elapsed timer).
 * Options: `alias` (blind mode label) and `onRated` (called after a rating was saved).
 */
export function renderResultCard(result, run, { alias = null, onRated } = {}) {
  const active = ACTIVE_STATUSES.has(result.status);
  const since = toEpochMs(run.createdAt);
  return h('article', { class: `result-card result-${result.status}` },
    h('header', { class: 'result-card-head' },
      h('div', { class: 'result-title' },
        h('h4', {}, alias ?? (result.label || result.modelKey)),
        alias ? null : h('code', { class: 'muted small' }, result.apiModel ?? '')),
      statusBadge(result.status)),
    active
      ? h('div', { class: 'card-running' },
        h('span', { class: 'spinner', 'aria-hidden': 'true' }),
        h('span', {}, result.status === 'pending' ? 'Queued' : 'Generating'),
        h('span', { class: 'elapsed mono', dataset: { since: String(since) } }, formatElapsed(since)))
      : null,
    result.error ? h('p', { class: 'card-error', role: 'alert' }, result.error) : null,
    renderImages(result, run, { alias, onRated }),
    renderResultDetails(result, { blind: Boolean(alias) }));
}
