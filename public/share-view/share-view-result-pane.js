/**
 * Right pane of the share viewer: per run group, one card per shared result with its label
 * (and API model when shared), status, large media previews, timing and cost when present,
 * and the error text of failed results. All text goes through textContent.
 */
import { h, statusBadge } from '../modules/dom-helpers.js';
import { formatMs, formatDateTime, formatCost } from '../modules/format-helpers.js';
import { safeAssetUrl, mediaKind, createPaneGallery, mediaTile } from './share-view-media.js';
import { groupHeader } from './share-view-group-header.js';

/** Snapshot statuses mapped onto the app's badge classes. */
const STATUS = {
  succeeded: ['ok', 'Thành công'], ok: ['ok', 'Thành công'],
  failed: ['error', 'Lỗi'], error: ['error', 'Lỗi'],
  skipped: ['skipped', 'Bỏ qua'], pending: ['pending', 'Đang chờ'], running: ['running', 'Đang chạy'],
};

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

function mediaMeta(item) {
  const parts = [];
  if (finite(item.width) && finite(item.height)) parts.push(`${item.width}×${item.height}`);
  if (finite(item.durationS)) parts.push(`${item.durationS} s`);
  return parts.join(' · ');
}

function renderMetrics(result) {
  const rows = [];
  if (finite(result.latencyMs)) rows.push(['Latency', formatMs(result.latencyMs)]);
  if (result.submittedAt) rows.push(['Gửi lúc', formatDateTime(result.submittedAt)]);
  if (result.createdAt) rows.push(['Tạo lúc', formatDateTime(result.createdAt)]);
  if (finite(result.estCost)) rows.push(['Cost', `$${formatCost(result.estCost)}`]);
  return rows.length ? h('dl', { class: 'metrics' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : null;
}

function renderResult(result, index, gallery) {
  const label = String(result?.label ?? `Result ${index + 1}`);
  const [badgeClass, badgeText] = STATUS[result?.status] ?? ['info', String(result?.status ?? '—')];
  const media = (Array.isArray(result?.media) ? result.media : []).map((item, i) => {
    const url = safeAssetUrl(item?.url);
    if (!url) return h('div', { class: 'share-media share-media-missing muted small' }, 'Không còn');
    const kind = mediaKind(item.kind);
    const title = `${label} · ${i + 1}`;
    return mediaTile({ url, kind, label: title, large: true, onOpen: gallery.add({ url, kind, title, caption: mediaMeta(item) }) });
  });
  return h('article', { class: 'share-result-card stack' },
    h('header', { class: 'row between' },
      h('div', {}, h('h4', {}, label), result?.apiModel ? h('span', { class: 'muted small mono' }, String(result.apiModel)) : null),
      statusBadge(badgeClass, badgeText)),
    media.length ? h('div', { class: 'share-result-media' }, media) : null,
    result?.error ? h('p', { class: 'field-note error' }, String(result.error)) : null,
    renderMetrics(result ?? {}));
}

/** @param {object[]} groups snapshot groups (already validated as an array) */
export function renderResultPane(groups) {
  const gallery = createPaneGallery();
  return groups.map((group, i) => {
    const results = Array.isArray(group?.results) ? group.results : [];
    return h('section', { class: 'share-group stack' },
      groupHeader(group, i),
      results.length
        ? results.map((result, j) => renderResult(result, j, gallery))
        : h('p', { class: 'muted small' }, 'Không có kết quả được chia sẻ.'));
  });
}
