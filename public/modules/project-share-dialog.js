/**
 * "Chia sẻ" dialog of a project (deployed site only): tick several tasks, choose each task's own
 * fields and results, create one read-only link (POST /api/projects/:pid/shares) and copy it,
 * list the project's active links (GET /api/projects/:pid/shares), change a link's lifetime
 * (PATCH /api/shares/:id) or content (share-content-edit-dialog.js) and
 * revoke one (DELETE /api/shares/:id). The link URL is returned only once, at creation.
 */
import { h, clear, button } from './dom-helpers.js';
import { api, enc, asArray } from './api-client.js';
import { state } from './app-state.js';
import { openModal, confirmAction } from './modal-dialogs.js';
import { reportError, showToast } from './toast-notifications.js';
import { formatDateTime } from './format-helpers.js';
import { copyLink, expiryText } from './task-share-dialog.js';
import { createShareTaskSelectionForm } from './share-task-selection-form.js';
import { shareContentEditButton } from './share-content-edit-dialog.js';
import { createShareHoursField, createShareExpiryEditor } from './share-expiry-controls.js';

const COUNTDOWN_MS = 30_000;

/** Whether this deployment supports project share links (the Bun local server reports no such flag). */
export const projectShareAvailable = () => state.capabilities?.projectShare === true;

export async function openProjectShareDialog(project) {
  const body = h('div', { class: 'stack share-dialog' });
  let timer = null;
  let creating = false;
  openModal({ title: `Chia sẻ project "${project.name}"`, content: body, wide: true, onClose: () => clearInterval(timer) });

  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  const errorEl = h('p', { class: 'field-note error', role: 'alert', hidden: true });
  const createdHost = h('div', { class: 'stack' });
  const activeList = h('ul', { class: 'share-active-list' });
  const createBtn = button('Tạo link', () => void create(), { variant: 'primary' });
  const form = createShareTaskSelectionForm({ tasks, onChange: onSelectionChange });
  const hoursField = createShareHoursField({ oldestSelectedAt: form.oldestSelectedAt, onChange: () => showError('') });

  body.append(
    form.el,
    hoursField.el,
    errorEl,
    h('div', { class: 'row end' }, createBtn),
    createdHost,
    h('section', { class: 'stack share-active' },
      h('h4', {}, 'Link project đang hoạt động'),
      h('p', { class: 'field-note' }, 'Link chỉ hiển thị một lần khi tạo. "Sửa hạn" đổi tổng thời gian của link (tính từ lúc tạo) mà không đổi link.'),
      activeList));

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  function onSelectionChange() {
    createBtn.disabled = creating || !form.submittable();
    hoursField.refresh();
  }

  async function create() {
    const selection = form.validate();
    if (selection.error) return showError(selection.error);
    const hours = hoursField.hours();
    if (hours === null) return showError('Hiệu lực phải là số giờ nguyên từ 1 đến 168.');
    showError('');
    creating = true;
    onSelectionChange();
    try {
      const share = await api.post(`/api/projects/${enc(project.id)}/shares`, { tasks: selection.tasks, hours });
      if (typeof share?.url !== 'string') throw new Error('Phản hồi không có link');
      const input = h('input', { type: 'text', readonly: true, value: share.url, class: 'share-url', 'aria-label': 'Link chia sẻ project', onFocus: (e) => e.target.select() });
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
      creating = false;
      onSelectionChange();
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
    const names = Array.isArray(share.taskNames) ? share.taskNames.join(', ') : '';
    const editor = createShareExpiryEditor(share, refreshActive);
    return h('li', { class: 'stack share-active-item' },
      h('div', { class: 'row between' },
        h('div', { class: 'stack share-active-meta' },
          h('span', { class: 'small' }, `${share.id} · tạo ${formatDateTime(share.createdAt)}`),
          h('span', { class: 'muted small' }, `${Number(share.taskCount) || 0} task · ${Number(share.resultCount) || 0} kết quả${names ? ` · ${names}` : ''}`),
          h('span', { class: 'muted small share-expiry', dataset: { expiresAt: share.expiresAt ?? '' } }, expiryText(share.expiresAt))),
        h('div', { class: 'row share-active-actions' },
          shareContentEditButton(share, refreshActive),
          editor.toggle,
          button('Thu hồi', () => void revoke(share), { variant: 'ghost danger' }))),
      editor.panel);
  }

  async function refreshActive() {
    try {
      const shares = asArray(await api.get(`/api/projects/${enc(project.id)}/shares`), 'shares');
      clear(activeList).append(...(shares.length
        ? shares.map(renderShare)
        : [h('li', { class: 'muted small' }, 'Chưa có link nào đang hoạt động.')]));
    } catch (err) {
      clear(activeList).append(h('li', { class: 'field-note error' }, `Không tải được danh sách link: ${err?.message ?? err}`));
    }
  }

  form.refresh();
  timer = setInterval(() => {
    activeList.querySelectorAll('.share-expiry').forEach((el) => { el.textContent = expiryText(el.dataset.expiresAt); });
    hoursField.refresh(); // keep the new link's expiry preview and media warning current
  }, COUNTDOWN_MS);
  await refreshActive();
}
