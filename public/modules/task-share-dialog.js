/**
 * "Chia sẻ" dialog of a task (deployed site only): pick which fields and which run results go into
 * a read-only snapshot, create a share link (POST /api/tasks/:tid/shares) and copy it, list the
 * task's active links (GET /api/tasks/:tid/shares) with their expiry, change a link's lifetime
 * (PATCH /api/shares/:id) or content (share-content-edit-dialog.js) and
 * revoke one (DELETE /api/shares/:id). The link URL is returned only once, at creation.
 */
import { h, clear, button, loadingState } from './dom-helpers.js';
import { api, enc, asArray } from './api-client.js';
import { state } from './app-state.js';
import { openModal, confirmAction } from './modal-dialogs.js';
import { reportError, showToast } from './toast-notifications.js';
import { formatDateTime, toEpochMs } from './format-helpers.js';
import { createShareResultPicker, taskRuns } from './task-share-result-picker.js';
import { createShareHoursField, createShareExpiryEditor } from './share-expiry-controls.js';
import { shareContentEditButton } from './share-content-edit-dialog.js';

const FIELDS = [
  ['prompt', 'Prompt'], ['model', 'Model'], ['params', 'Params'],
  ['refs', 'References'], ['timing', 'Thời gian tạo'], ['cost', 'Cost'],
];
const FIELD_LABELS = new Map(FIELDS);
const COUNTDOWN_MS = 30_000;
/** Same cap the Worker enforces per link (MAX_SHARED_RESULTS). */
const MAX_SHARED_RESULTS = 50;

/** Whether this deployment supports share links (the Bun local server reports no such flag). */
export const taskShareAvailable = () => state.capabilities?.taskShare === true;

/** "còn 71 giờ 5 phút" style remaining time until `expiresAt`. */
export function expiryText(expiresAt) {
  const left = toEpochMs(expiresAt) - Date.now();
  if (left <= 0) return 'Đã hết hạn';
  const minutes = Math.floor(left / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours ? `Hết hạn sau ${hours} giờ ${minutes % 60} phút` : `Hết hạn sau ${Math.max(minutes, 1)} phút`;
}

/** Copy `text`; when the clipboard API is unavailable or refused, select the input instead. */
export async function copyLink(input) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
    await navigator.clipboard.writeText(input.value);
    showToast('Đã sao chép link chia sẻ', 'success');
  } catch {
    input.focus();
    input.select();
    showToast('Link đã được chọn, nhấn Ctrl/Cmd+C để sao chép', 'info');
  }
}

export async function openTaskShareDialog(task) {
  const body = h('div', { class: 'stack share-dialog' }, loadingState());
  let timer = null;
  // Esc can close the dialog while a request is in flight: stop before starting the countdown.
  let closed = false;
  openModal({ title: `Chia sẻ "${task.name}"`, content: body, wide: true, onClose: () => { closed = true; clearInterval(timer); } });

  let runs;
  try {
    runs = await taskRuns(task.id);
  } catch (err) {
    clear(body).append(h('p', { class: 'field-note error' }, `Không tải được danh sách kết quả: ${err?.message ?? err}`));
    return;
  }
  if (closed) return;

  const fieldBoxes = FIELDS.map(([key, label]) => ({ key, box: h('input', { type: 'checkbox', checked: true }), label }));
  const picker = createShareResultPicker(runs);
  const hoursField = createShareHoursField({ oldestSelectedAt: picker.oldestSelectedAt, onChange: () => showError('') });
  // Picker buttons set .checked without a change event; re-check the media warning after any click.
  picker.el.addEventListener('change', hoursField.refresh);
  picker.el.addEventListener('click', () => queueMicrotask(hoursField.refresh));
  const errorEl = h('p', { class: 'field-note error', role: 'alert', hidden: true });
  const createdHost = h('div', { class: 'stack' });
  const activeList = h('ul', { class: 'share-active-list' });
  const createBtn = button('Tạo link', () => void create(), { variant: 'primary' });

  clear(body).append(
    h('fieldset', { class: 'share-fieldset' },
      h('legend', { class: 'field-label' }, 'Nội dung'),
      h('div', { class: 'share-field-grid' },
        fieldBoxes.map(({ box, label }) => h('label', { class: 'check-field' }, box, h('span', {}, label))))),
    picker.el,
    hoursField.el,
    errorEl,
    h('div', { class: 'row end' }, createBtn),
    createdHost,
    h('section', { class: 'stack share-active' },
      h('h4', {}, 'Link đang hoạt động'),
      h('p', { class: 'field-note' }, 'Link chỉ hiển thị một lần khi tạo. "Sửa hạn" đổi tổng thời gian của link (tính từ lúc tạo) mà không đổi link.'),
      activeList));

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  async function create() {
    const fields = Object.fromEntries(fieldBoxes.map(({ key, box }) => [key, box.checked]));
    const results = picker.selected();
    if (!Object.values(fields).some(Boolean) && !results.length) {
      showError('Chọn ít nhất một nội dung hoặc một kết quả để chia sẻ.');
      return;
    }
    if (results.length > MAX_SHARED_RESULTS) {
      showError(`Mỗi link chia sẻ tối đa ${MAX_SHARED_RESULTS} kết quả (đang chọn ${results.length}).`);
      return;
    }
    const hours = hoursField.hours();
    if (hours === null) {
      showError('Hiệu lực phải là số giờ nguyên từ 1 đến 168.');
      return;
    }
    showError('');
    createBtn.disabled = true;
    try {
      const share = await api.post(`/api/tasks/${enc(task.id)}/shares`, { fields, results, hours });
      if (typeof share?.url !== 'string') throw new Error('Phản hồi không có link');
      const input = h('input', { type: 'text', readonly: true, value: share.url, class: 'share-url', 'aria-label': 'Link chia sẻ', onFocus: (e) => e.target.select() });
      clear(createdHost).append(
        h('div', { class: 'field' },
          h('span', { class: 'field-label' }, 'Link mới'),
          h('div', { class: 'row share-url-row' }, input, button('Copy', () => void copyLink(input)))),
        h('p', { class: 'field-note' }, `${expiryText(share.expiresAt)}. Hãy sao chép ngay: link không hiển thị lại sau khi đóng hộp thoại.`));
      await copyLink(input);
      await refreshActive();
    } catch (err) {
      showError(`Không tạo được link: ${err?.message ?? err}`);
    } finally {
      createBtn.disabled = false;
    }
  }

  async function revoke(share) {
    const ok = await confirmAction({
      title: 'Thu hồi link',
      message: 'Người đang giữ link này sẽ không xem được nữa. Thu hồi?',
      confirmLabel: 'Thu hồi',
    });
    if (!ok) return;
    try {
      await api.del(`/api/shares/${enc(share.id)}`);
      showToast('Đã thu hồi link', 'success');
    } catch (err) {
      reportError(err, 'Không thu hồi được link');
    }
    await refreshActive();
  }

  function renderShare(share) {
    const fields = Object.entries(share.fields ?? {}).filter(([, on]) => on).map(([key]) => FIELD_LABELS.get(key) ?? key);
    const countdown = h('span', { class: 'muted small share-expiry', dataset: { expiresAt: share.expiresAt ?? '' } }, expiryText(share.expiresAt));
    // An edited task link can cover several tasks of the project.
    const names = Number(share.taskCount) > 1 && Array.isArray(share.taskNames) ? ` · ${share.taskNames.length} task: ${share.taskNames.join(', ')}` : '';
    const editor = createShareExpiryEditor(share, refreshActive);
    return h('li', { class: 'stack share-active-item' },
      h('div', { class: 'row between' },
        h('div', { class: 'stack share-active-meta' },
          h('span', { class: 'small' }, `${share.id} · tạo ${formatDateTime(share.createdAt)}`),
          h('span', { class: 'muted small' }, `${fields.join(', ') || 'Không có trường'} · ${Number(share.resultCount) || 0} kết quả${names}`),
          countdown),
        h('div', { class: 'row share-active-actions' },
          shareContentEditButton(share, refreshActive),
          editor.toggle,
          button('Thu hồi', () => void revoke(share), { variant: 'ghost danger' }))),
      editor.panel);
  }

  async function refreshActive() {
    try {
      const shares = asArray(await api.get(`/api/tasks/${enc(task.id)}/shares`), 'shares');
      clear(activeList).append(...(shares.length
        ? shares.map(renderShare)
        : [h('li', { class: 'muted small' }, 'Chưa có link nào đang hoạt động.')]));
    } catch (err) {
      clear(activeList).append(h('li', { class: 'field-note error' }, `Không tải được danh sách link: ${err?.message ?? err}`));
    }
  }

  timer = setInterval(() => {
    activeList.querySelectorAll('.share-expiry').forEach((el) => { el.textContent = expiryText(el.dataset.expiresAt); });
    hoursField.refresh(); // keep the new link's expiry preview and media warning current
  }, COUNTDOWN_MS);
  await refreshActive();
}
