/**
 * Public read-only viewer of a shared task or project snapshot (opened as "/?share=<token>").
 * Fetches GET /s/<token> and renders a header (task name, "Chỉ xem", expiry) above two
 * independently scrolling halves: inputs on the left, results on the right. A project link (v2)
 * adds a task sidebar (a dropdown on narrow screens) that switches those halves. Any missing,
 * revoked or expired token shows a single "link no longer valid" message.
 * Loads only /share-view/* and the few shared modules the deployment serves publicly.
 */
import { h, clear } from '../modules/dom-helpers.js';
import { kindBadge, shareHeader, taskPanes } from './share-view-task-panes.js';
import { renderProjectSnapshot } from './share-view-project.js';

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
  if (!data || typeof data !== 'object') return null;
  return Array.isArray(data.groups) || (data.v === 2 && Array.isArray(data.tasks)) ? data : null;
}

function renderSnapshot(snapshot) {
  if (snapshot.v === 2) {
    renderProjectSnapshot(root, snapshot);
    return;
  }
  const name = String(snapshot.taskName ?? 'Task');
  document.title = `${name} · Chỉ xem`;
  clear(root).append(shareHeader(name, kindBadge(snapshot.kind), snapshot.expiresAt), taskPanes(snapshot.groups));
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
