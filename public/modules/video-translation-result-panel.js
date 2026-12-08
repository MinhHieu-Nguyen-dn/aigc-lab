/**
 * Result area for the selected video translation job: processing state with indeterminate bar and
 * elapsed time, error card, or original vs translated players with download / audio links,
 * usage + cost metrics and the collapsible API request.
 */
import { h, emptyState } from './dom-helpers.js';
import { formatDateTime, toEpochMs } from './format-helpers.js';
import {
  statusPill, formatUsd, resolveMedia, remoteLinkNote, jobErrorCard, jobRequestDetails, metricsList, formatUsage,
} from './aidge-shared-widgets.js';

const CAP_LABELS = { speech: 'Speech', visual: 'Visual text' };

function player(title, url, extra) {
  return h('figure', { class: 'tl-player' },
    h('figcaption', { class: 'tl-player-title' }, title),
    url
      ? h('video', { src: url, controls: true, preload: 'metadata', playsinline: true, 'aria-label': `${title} video` })
      : h('div', { class: 'tl-player-missing muted small' }, 'Not available'),
    extra ?? null);
}

function runningBody(job) {
  return h('div', { class: 'tl-result-running', role: 'status' },
    h('div', { class: 'tl-skeleton tl-skeleton-video tl-shimmer' }, h('span', { class: 'spinner', 'aria-hidden': 'true' })),
    h('span', { class: 'tl-progress tl-progress-wide', role: 'progressbar', 'aria-label': 'Processing' }),
    h('p', { class: 'muted' }, 'Processing… Aidge usually needs about as long as the video itself. Elapsed ',
      h('span', { class: 'tl-elapsed', dataset: { since: String(toEpochMs(job.createdAt)) } }),
      h('br'), h('span', { class: 'small' }, 'You can leave this page; the job keeps running on the server.')));
}

function doneBody(job) {
  const r = job.result ?? {};
  const video = resolveMedia(r.videoUrl, r.remoteVideoUrl);
  const audio = resolveMedia(r.audioUrl, r.remoteAudioUrl);
  if (!video && !audio) return emptyState('No output returned', 'Aidge finished without a video. Check the API request below.');
  const actions = h('div', { class: 'row' },
    video ? h('a', { class: 'btn primary', href: video.url, download: `translated-${job.id}.mp4`, target: video.remote ? '_blank' : null, rel: 'noopener' }, 'Download video') : null,
    audio ? h('a', { class: 'btn', href: audio.url, download: `translated-${job.id}-audio`, target: audio.remote ? '_blank' : null, rel: 'noopener' }, 'Audio track') : null);
  return h('div', { class: 'stack' },
    h('div', { class: 'tl-players' },
      player('Original', job.input?.videoUrl ?? null),
      player('Translated', video?.url ?? null)),
    video?.remote || audio?.remote ? remoteLinkNote() : null,
    actions);
}

export function renderVideoTranslationResult(host, job, label) {
  if (!job) {
    host.replaceChildren(h('div', { class: 'panel tl-result' },
      emptyState('Your translated video appears here', 'Paste a public MP4/MOV URL, choose what to translate and press "Translate video". Jobs keep running even if you leave.')));
    return;
  }
  const caps = (job.input?.capabilities ?? []).map((c) => CAP_LABELS[c] ?? c).join(' + ');
  const langs = job.input?.targetLanguage ? `${label(job.input?.sourceLanguage)} → ${label(job.input.targetLanguage)}` : label(job.input?.sourceLanguage);
  const body = job.status === 'running' ? runningBody(job) : job.status === 'error' ? jobErrorCard(job) : doneBody(job);
  const r = job.result ?? {};
  host.replaceChildren(h('section', { class: 'panel stack tl-result', 'aria-labelledby': 'tl-video-result-title', 'aria-busy': String(job.status === 'running') },
    h('div', { class: 'row between' },
      h('div', { class: 'stack tl-result-heading' },
        h('h2', { id: 'tl-video-result-title', class: 'tl-panel-title' }, langs),
        caps ? h('span', { class: 'muted small' }, caps) : null),
      statusPill(job.status)),
    body,
    metricsList([
      ['Request ID', job.requestId ? h('code', {}, job.requestId) : null],
      ['Task ID', job.upstreamTaskId ? h('code', {}, job.upstreamTaskId) : null],
      ['Upstream status', r.upstreamStatus ?? null],
      ['Duration', Number.isFinite(Number(r.durationSec)) && r.durationSec !== null ? `${Number(r.durationSec).toFixed(1)} s` : null],
      ['Usage', formatUsage(r.usage)],
      ['Est. cost', formatUsd(job.estimatedCostUsd)],
      ['Created', formatDateTime(job.createdAt)],
      ['Updated', job.updatedAt ? formatDateTime(job.updatedAt) : null],
    ]),
    jobRequestDetails(job)));
}
