/**
 * Public read-only viewer of a shared task snapshot (opened as "/?share=<token>").
 * Fetches GET /s/<token> and renders a header (task name, "Chỉ xem", expiry) above two
 * independently scrolling halves: inputs on the left, results on the right. Any missing,
 * revoked or expired token shows a single "link no longer valid" message.
 * Loads only /share-view/* and the few shared modules the deployment serves publicly.
 */
import { h, clear } from '../modules/dom-helpers.js';
import { formatDateTime } from '../modules/format-helpers.js';
import { renderInputPane } from './share-view-input-pane.js';
import { renderResultPane } from './share-view-result-pane.js';

const INVALID_MESSAGE = 'Link không còn hiệu lực hoặc đã hết hạn.';
const root = document.getElementById('share-root');

function showMessage(text) {
  clear(root).append(h('div', { class: 'share-message' }, h('p', { class: 'empty-title' }, text)));
}

/** Token from "?share=…"; tokens are base64url, so anything else is rejected without a request. */
function readToken() {
  const token = new URLSearchParams(location.search).get('share') ?? '';
  return /^[A-Za-z0-9_-]{16,256}$/.test(token) ? token : null;
}

async function fetchSnapshot(token) {
  const res = await fetch(`/s/${encodeURIComponent(token)}`, {
    headers: { Accept: 'application/json' }, cache: 'no-store', referrerPolicy: 'no-referrer',
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data && typeof data === 'object' && Array.isArray(data.groups) ? data : null;
}

function renderSnapshot(snapshot) {
  const name = String(snapshot.taskName ?? 'Task');
  document.title = `${name} · Chỉ xem`;
  const groups = snapshot.groups;
  const kindLabel = snapshot.kind === 'video' ? 'Video task' : snapshot.kind === 'image' ? 'Image task' : null;
  clear(root).append(
    h('header', { class: 'share-header' },
      h('div', { class: 'row' },
        h('img', { class: 'brand-mark', src: '/favicon.svg', alt: '', width: 24, height: 24 }),
        h('h1', {}, name),
        kindLabel ? h('span', { class: `badge kind-badge kind-${snapshot.kind}` }, kindLabel) : null,
        h('span', { class: 'badge share-readonly' }, 'Chỉ xem')),
      snapshot.expiresAt ? h('span', { class: 'muted small' }, `Hết hạn: ${formatDateTime(snapshot.expiresAt)}`) : null),
    h('main', { class: 'share-panes' },
      h('section', { class: 'share-pane', 'aria-label': 'Input' },
        h('h2', { class: 'share-pane-title' }, 'Input'),
        groups.length ? renderInputPane(groups) : h('p', { class: 'muted' }, 'Không có dữ liệu.')),
      h('section', { class: 'share-pane', 'aria-label': 'Kết quả' },
        h('h2', { class: 'share-pane-title' }, 'Kết quả'),
        groups.length ? renderResultPane(groups) : h('p', { class: 'muted' }, 'Không có dữ liệu.'))));
}

async function boot() {
  const token = readToken();
  if (!token) { showMessage(INVALID_MESSAGE); return; }
  let snapshot = null;
  try {
    snapshot = await fetchSnapshot(token);
  } catch (err) {
    console.error('Could not load the shared task', err);
    showMessage('Không tải được nội dung. Kiểm tra kết nối rồi tải lại trang.');
    return;
  }
  if (!snapshot) { showMessage(INVALID_MESSAGE); return; }
  try {
    renderSnapshot(snapshot);
  } catch (err) {
    console.error('Could not render the shared task', err);
    showMessage(INVALID_MESSAGE);
  }
}

void boot();
