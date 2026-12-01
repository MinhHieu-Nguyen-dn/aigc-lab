/**
 * Job history grid shared by Image and Video Translation: one card per job with a thumbnail,
 * language pair, status pill, time (live elapsed + indeterminate bar while running) and a delete
 * button. Selecting a card shows the job in the result area above.
 */
import { h, emptyState, loadingState, button } from './dom-helpers.js';
import { formatDateTime, toEpochMs } from './format-helpers.js';
import { statusPill, resolveMedia } from './aidge-shared-widgets.js';

function imageThumb(job) {
  const out = job.result?.images?.[0];
  const media = resolveMedia(out?.url, out?.remoteUrl) ?? resolveMedia(null, job.input?.imageUrl);
  return media
    ? h('img', { src: media.url, alt: '', loading: 'lazy', onError: (e) => e.target.classList.add('tl-thumb-broken') })
    : null;
}

function videoThumb(job) {
  const media = resolveMedia(job.result?.videoUrl, null);
  return media
    ? h('video', { src: `${media.url}#t=0.5`, preload: 'metadata', muted: true, playsinline: true, tabindex: '-1', 'aria-hidden': 'true' })
    : h('span', { class: 'tl-thumb-glyph', 'aria-hidden': 'true' }, '▶');
}

function videoCaps(job) {
  const caps = Array.isArray(job.input?.capabilities) ? job.input.capabilities : [];
  return caps.map((c) => (c === 'speech' ? 'Speech' : c === 'visual' ? 'Visual' : c)).join(' + ');
}

/**
 * @param {HTMLElement} host
 * @param {{ctl: object, kind: 'image'|'video', label: (code: string) => string, emptyHint: string}} opts
 */
export function renderTranslationJobList(host, { ctl, kind, label, emptyHint }) {
  if (ctl.loading && !ctl.jobs.length) { host.replaceChildren(loadingState('Loading translations…')); return; }
  if (ctl.loadError) {
    host.replaceChildren(emptyState('Could not load translations', ctl.loadError.message,
      button('Retry', () => void ctl.load())));
    return;
  }
  if (!ctl.jobs.length) { host.replaceChildren(emptyState('No translations yet', emptyHint)); return; }

  const cards = ctl.jobs.map((job) => {
    const active = job.id === ctl.selectedId;
    const running = job.status === 'running';
    const src = job.input?.sourceLanguage;
    const tgt = job.input?.targetLanguage;
    const langs = tgt ? `${label(src)} → ${label(tgt)}` : label(src);
    const title = kind === 'image' ? `Image translation ${langs}` : `Video translation ${langs}`;
    return h('li', { class: `tl-job-card${active ? ' active' : ''} tl-${job.status}` },
      h('button', {
        type: 'button', class: 'tl-job-select', 'aria-pressed': String(active), 'aria-label': `${title}, ${job.status}`,
        onClick: () => ctl.select(job.id),
      },
      h('span', { class: `tl-job-thumb${running ? ' tl-shimmer' : ''}` },
        kind === 'image' ? imageThumb(job) : videoThumb(job),
        running ? h('span', { class: 'spinner tl-thumb-spinner', 'aria-hidden': 'true' }) : null),
      h('span', { class: 'tl-job-body' },
        h('span', { class: 'tl-job-langs' }, langs),
        kind === 'video' ? h('span', { class: 'muted small' }, videoCaps(job)) : null,
        h('span', { class: 'row tl-job-meta' },
          statusPill(job.status),
          running
            ? h('span', { class: 'muted small tl-elapsed', dataset: { since: String(toEpochMs(job.createdAt)) } })
            : h('time', { class: 'muted small', datetime: String(job.createdAt ?? '') }, formatDateTime(job.createdAt))),
        running ? h('span', { class: 'tl-progress', role: 'progressbar', 'aria-label': 'Processing' }) : null)),
      h('button', {
        type: 'button', class: 'icon-btn tl-job-delete', 'aria-label': `Delete ${title}`, title: 'Delete',
        onClick: () => void ctl.remove(job.id),
      }, '×'));
  });
  host.replaceChildren(h('ul', { class: 'tl-job-grid', 'aria-label': 'Translation jobs' }, cards));
}
