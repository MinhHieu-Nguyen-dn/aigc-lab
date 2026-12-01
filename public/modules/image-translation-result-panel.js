/**
 * Result area for the selected image translation job: running skeleton, error card, or the
 * before/after comparison with download + lightbox, detected text areas and job metrics,
 * followed by the collapsible API request.
 */
import { h, emptyState } from './dom-helpers.js';
import { formatDateTime, toEpochMs } from './format-helpers.js';
import { openImageGallery } from './image-gallery-lightbox.js';
import { createBeforeAfterSlider } from './before-after-compare-slider.js';
import {
  statusPill, formatUsd, resolveMedia, remoteLinkNote, jobErrorCard, jobRequestDetails, metricsList, formatUsage,
} from './aidge-shared-widgets.js';

function textAreasList(areas) {
  const rows = (Array.isArray(areas) ? areas : []).filter((a) => a && (a.source || a.translated));
  if (!rows.length) return h('p', { class: 'muted small' }, 'No text areas were reported.');
  return h('ol', { class: 'tl-text-areas' }, rows.map((a) => h('li', {},
    h('span', { class: 'tl-text-src' }, a.source ?? '—'),
    h('span', { class: 'tl-text-arrow', 'aria-hidden': 'true' }, '→'),
    h('span', { class: 'tl-text-dst' }, a.translated ?? '—'))));
}

function metrics(job) {
  return metricsList([
    ['Status', job.status],
    ['Request ID', job.requestId ? h('code', {}, job.requestId) : null],
    ['Est. cost', formatUsd(job.estimatedCostUsd)],
    ['Usage', formatUsage(job.result?.usage)],
    ['Created', formatDateTime(job.createdAt)],
    ['Updated', job.updatedAt ? formatDateTime(job.updatedAt) : null],
  ]);
}

function runningSkeleton(job) {
  return h('div', { class: 'tl-result-running', role: 'status' },
    h('div', { class: 'tl-skeleton tl-shimmer' }, h('span', { class: 'spinner', 'aria-hidden': 'true' })),
    h('p', { class: 'muted' }, 'Translating… this usually takes a few seconds. ',
      h('span', { class: 'tl-elapsed', dataset: { since: String(toEpochMs(job.createdAt)) } })));
}

/** Done job: compare slider (one per output image when several were returned), actions, text areas. */
function doneBody(job, label) {
  const sourceUrl = job.result?.sourceUrl ?? job.input?.imageUrl ?? null;
  const outputs = (job.result?.images ?? [])
    .map((img) => ({ img, media: resolveMedia(img?.url, img?.remoteUrl) }))
    .filter((o) => o.media);
  if (!outputs.length) return emptyState('No translated image returned', 'Aidge finished without an output image. Check the API request below.');

  return outputs.map(({ img, media }, i) => {
    const title = `Translated (${label(img.language ?? job.input?.targetLanguage)})`;
    const items = [
      { url: media.url, title },
      sourceUrl ? { url: sourceUrl, title: 'Original' } : null,
    ].filter(Boolean);
    const open = () => openImageGallery({ items, index: 0 });
    return h('div', { class: 'stack tl-output' },
      createBeforeAfterSlider({ beforeUrl: sourceUrl, afterUrl: media.url, onOpen: open }),
      media.remote ? remoteLinkNote() : null,
      h('div', { class: 'row' },
        h('a', { class: 'btn primary', href: media.url, download: `translated-${job.id}-${i + 1}.${(media.url.split('?')[0].match(/\.(png|jpe?g|webp|bmp)$/i)?.[1] ?? 'png').toLowerCase()}`, target: media.remote ? '_blank' : null, rel: 'noopener' }, 'Download'),
        h('button', { type: 'button', class: 'btn', onClick: open }, 'Open in viewer'),
        h('span', { class: 'muted small' }, 'Drag the divider or use ← → to compare.')));
  });
}

export function renderImageTranslationResult(host, job, label) {
  if (!job) {
    host.replaceChildren(h('div', { class: 'panel tl-result' },
      emptyState('Your translation appears here', 'Paste a public image URL, pick the languages and press "Translate image". Results stay in the history below.')));
    return;
  }
  const langs = `${label(job.input?.sourceLanguage)} → ${label(job.input?.targetLanguage)}`;
  const body = job.status === 'running' ? runningSkeleton(job)
    : job.status === 'error' ? jobErrorCard(job)
      : doneBody(job, label);
  const showTexts = job.status === 'done';
  host.replaceChildren(h('section', { class: 'panel stack tl-result', 'aria-labelledby': 'tl-image-result-title', 'aria-busy': String(job.status === 'running') },
    h('div', { class: 'row between' },
      h('h2', { id: 'tl-image-result-title', class: 'tl-panel-title' }, langs),
      statusPill(job.status)),
    body,
    h('div', { class: 'tl-result-meta' },
      showTexts ? h('div', { class: 'stack tl-texts' }, h('h3', { class: 'section-title' }, 'Detected text'), textAreasList(job.result?.textAreas)) : null,
      h('div', { class: 'stack' }, h('h3', { class: 'section-title' }, 'Details'), metrics(job))),
    jobRequestDetails(job)));
}
