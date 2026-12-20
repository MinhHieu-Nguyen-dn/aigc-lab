/**
 * Per-model card for a video run: the generated video(s) (`<video controls preload="metadata">`
 * + download + like/dislike, rating index = position in `videos`; the last frame when the model
 * returned one, handy as the first frame of the next shot), metrics (latency, submit
 * latency, download time, request id, est. cost, mode, upstream task status / id, size,
 * duration, file size), omitted params, error and the collapsible API request.
 * While pending/running it shows an elapsed timer and the upstream task status.
 * Blind mode (`alias` set) shows the alias and hides the API model, timings, cost, usage, the
 * API request, omitted params and error details (both can reveal the model or its family).
 */
import { h, statusBadge } from './dom-helpers.js';
import { formatMs, formatBytes, formatElapsed, toEpochMs } from './format-helpers.js';
import { jsonDetails } from './compile-request-view.js';
import { renderRequestDetails } from './request-details.js';
import { renderRatingButtons } from './image-rating-buttons.js';
import { recordRating } from './run-controller.js';
import { BLIND_HIDDEN_METRICS } from './result-card.js';
import { blindSafeError } from './compare-blind-mode.js';
import { usd } from './video-model-checklist.js';

const ACTIVE_STATUSES = new Set(['pending', 'running']);
const present = (v) => v !== null && v !== undefined && v !== '';

function fileName(url, index) {
  const last = String(url ?? '').split('?')[0].split('/').pop();
  return last || `video-${index + 1}.mp4`;
}

function renderVideos(result, run, { alias, onRated }) {
  const videos = Array.isArray(result.videos) ? result.videos : [];
  if (!videos.length) return null;
  const name = alias ?? (result.label || result.modelKey);
  return h('div', { class: 'card-videos' }, videos.map((video, i) => h('figure', { class: 'card-video' },
    video.expired
      ? h('div', { class: 'card-running', role: 'note' }, h('span', {}, 'Video expired — files on this deployment are kept for 72 hours.'))
      : h('video', {
        src: video.url, controls: true, preload: 'metadata', playsInline: true,
        'aria-label': `${name} · video ${i + 1}`,
      }),
    h('figcaption', { class: 'row between small' },
      h('span', { class: 'muted' }, [
        video.width && video.height ? `${video.width}×${video.height}` : '',
        present(video.durationSec) ? `${Number(video.durationSec).toFixed(1)} s` : '',
        video.bytes ? formatBytes(video.bytes) : '',
      ].filter(Boolean).join(' · ')),
      h('span', { class: 'row' },
        renderRatingButtons({
          runId: run.id, modelKey: result.modelKey, index: i, image: video,
          onRated: (rating) => { recordRating(run.id, result.modelKey, i, rating); onRated?.(); },
        }),
        video.expired ? null : h('a', { href: video.url, download: fileName(video.url, i) }, 'Download'))),
    video.lastFrameUrl && !video.expired ? renderLastFrame(video.lastFrameUrl, name, i) : null)));
}

/** Thumbnail + download link for the clip's last frame (returned on request by HappyWan). */
function renderLastFrame(url, name, i) {
  return h('div', { class: 'row small' },
    h('a', { href: url, target: '_blank', rel: 'noopener' },
      h('img', { src: url, alt: `${name} · video ${i + 1} · last frame`, loading: 'lazy', style: { maxHeight: '64px', borderRadius: '4px' } })),
    h('span', { class: 'muted' }, 'Last frame'),
    h('a', { href: url, download: fileName(url, i) }, 'Download'));
}

function renderMetrics(result, blind) {
  const videos = Array.isArray(result.videos) ? result.videos : [];
  const first = videos[0] ?? {};
  const totalBytes = videos.reduce((sum, v) => sum + (Number(v.bytes) || 0), 0);
  const rows = [
    ['Latency', present(result.latencyMs) ? formatMs(result.latencyMs) : null],
    ['Submit latency', present(result.submitLatencyMs) ? formatMs(result.submitLatencyMs) : null],
    ['Download', present(result.downloadMs) ? formatMs(result.downloadMs) : null],
    ['Est. cost', present(result.estCost) ? usd(result.estCost) : null],
    ['Mode', result.mode ? String(result.mode).toUpperCase() : null],
    ['Task status', result.taskStatus],
    ['Upstream task ID', result.upstreamTaskId],
    ['Request ID', result.requestId],
    ['Size', first.width && first.height ? `${first.width}×${first.height}` : null],
    ['Duration', present(first.durationSec) ? `${Number(first.durationSec).toFixed(1)} s` : null],
    ['File size', videos.length ? formatBytes(totalBytes) : null],
  ];
  const mono = new Set(['Request ID', 'Upstream task ID']);
  return h('dl', { class: 'metrics' }, rows
    .filter(([k, v]) => present(v) && !(blind && BLIND_HIDDEN_METRICS.has(k)))
    .flatMap(([k, v]) => [h('dt', {}, k), h('dd', { class: mono.has(k) ? 'mono' : '' }, String(v))]));
}

function renderRunning(result, run) {
  const since = toEpochMs(result.submittedAt) || toEpochMs(run.createdAt);
  const upstream = result.taskStatus ? `Upstream: ${result.taskStatus}` : null;
  return h('div', { class: 'card-running' },
    h('span', { class: 'spinner', 'aria-hidden': 'true' }),
    h('span', {}, result.status === 'pending' ? 'Queued' : 'Generating video'),
    h('span', { class: 'elapsed mono', dataset: { since: String(since) } }, formatElapsed(since)),
    upstream ? h('span', { class: 'muted small' }, upstream) : null);
}

/** Render one video result card. Options: `alias` (blind mode) and `onRated`. */
export function renderVideoResultCard(result, run, { alias = null, onRated } = {}) {
  const active = ACTIVE_STATUSES.has(result.status);
  const blind = Boolean(alias);
  const omitted = blind ? [] : result.omittedParams ?? [];
  const error = blindSafeError(result, alias);
  return h('article', { class: `result-card video-result-card result-${result.status}` },
    h('header', { class: 'result-card-head' },
      h('div', { class: 'result-title' },
        h('h4', {}, alias ?? (result.label || result.modelKey)),
        blind ? null : h('code', { class: 'muted small' }, result.apiModel ?? '')),
      statusBadge(result.status)),
    active ? renderRunning(result, run) : null,
    error ? h('p', { class: 'card-error', role: 'alert' }, error) : null,
    renderVideos(result, run, { alias, onRated }),
    renderMetrics(result, blind),
    omitted.length ? h('p', { class: 'field-note' }, `Omitted params (not supported by this model): ${omitted.join(', ')}`) : null,
    blind ? null : jsonDetails('Raw usage JSON', result.usage),
    blind ? null : renderRequestDetails(result));
}
