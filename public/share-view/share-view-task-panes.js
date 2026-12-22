/**
 * Building blocks shared by task and project links in the share viewer: the page header, the
 * kind badge and the two independently scrolling halves (inputs | results) of one task.
 */
import { h } from '../modules/dom-helpers.js';
import { formatDateTime } from '../modules/format-helpers.js';
import { renderInputPane } from './share-view-input-pane.js';
import { renderResultPane } from './share-view-result-pane.js';

const KIND_LABELS = { video: 'Video task', image: 'Image task' };

/** Kind badge of a task, or null when the snapshot carries no known kind. */
export function kindBadge(kind) {
  return KIND_LABELS[kind] ? h('span', { class: `badge kind-badge kind-${kind}` }, KIND_LABELS[kind]) : null;
}

/** The two independently scrolling halves (inputs | results) of one task's groups. */
export function taskPanes(groups) {
  const list = Array.isArray(groups) ? groups : [];
  return h('main', { class: 'share-panes' },
    h('section', { class: 'share-pane', 'aria-label': 'Input' },
      h('h2', { class: 'share-pane-title' }, 'Input'),
      list.length ? renderInputPane(list) : h('p', { class: 'muted' }, 'Không có dữ liệu.')),
    h('section', { class: 'share-pane', 'aria-label': 'Kết quả' },
      h('h2', { class: 'share-pane-title' }, 'Kết quả'),
      list.length ? renderResultPane(list) : h('p', { class: 'muted' }, 'Không có dữ liệu.')));
}

/** Page header: brand, title, optional badge, "Chỉ xem" and the expiry time. */
export function shareHeader(title, badge, expiresAt) {
  return h('header', { class: 'share-header' },
    h('div', { class: 'row' },
      h('img', { class: 'brand-mark', src: '/favicon.svg', alt: '', width: 24, height: 24 }),
      h('h1', {}, title),
      badge,
      h('span', { class: 'badge share-readonly' }, 'Chỉ xem')),
    expiresAt ? h('span', { class: 'muted small' }, `Hết hạn: ${formatDateTime(expiresAt)}`) : null);
}
