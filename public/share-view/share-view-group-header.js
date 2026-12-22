/**
 * Run group heading shared by both panes of the share viewer ("Lần chạy 1 · <time>").
 */
import { h } from '../modules/dom-helpers.js';
import { formatDateTime } from '../modules/format-helpers.js';

export function groupHeader(group, index) {
  const when = group?.createdAt ? formatDateTime(group.createdAt) : '';
  return h('h3', { class: 'share-group-title' }, `Lần chạy ${index + 1}`, when ? h('span', { class: 'muted small' }, ` · ${when}`) : null);
}
