/**
 * "Sửa nội dung" of an active share link (task or project link): loads what the link shows
 * (GET /api/shares/:id/content), lets the user change tasks, fields and results within the same
 * project, and saves it (PUT /api/shares/:id/content). Saving takes a new copy of the current data;
 * the URL and the expiry do not change.
 */
import { h, clear, button, loadingState } from './dom-helpers.js';
import { api, enc, asArray } from './api-client.js';
import { state } from './app-state.js';
import { openModal } from './modal-dialogs.js';
import { showToast } from './toast-notifications.js';
import { createShareTaskSelectionForm } from './share-task-selection-form.js';

/** Whether this deployment can change the content of an existing link. */
const shareContentEditAvailable = () => state.capabilities?.shareContentEdit === true;

/** One line per entry the link shows now that cannot be preselected. */
function missingText(item) {
  const what = item.kind === 'task' ? `Task "${item.taskName}"` : `Kết quả "${item.label ?? '?'}" của task "${item.taskName}"`;
  return `${what}: ${item.reason === 'deleted' ? 'đã bị xoá' : 'không xác định được từ link cũ, hãy chọn lại nếu cần'}`;
}

function missingWarning(missing) {
  if (!missing.length) return null;
  return h('div', { class: 'stack', role: 'status' },
    h('p', { class: 'field-note warn' }, 'Các mục sau đang có trong link nhưng không được chọn sẵn, và sẽ bị bỏ khỏi link khi lưu:'),
    h('ul', { class: 'field-note warn share-missing-list' }, missing.map((item) => h('li', {}, missingText(item)))));
}

/**
 * "Sửa nội dung" button of one active link, or null when the deployment does not support it.
 * @param {{id: string}} share
 * @param {() => Promise<void>|void} onSaved — reload the active list after a change
 */
export function shareContentEditButton(share, onSaved) {
  return shareContentEditAvailable()
    ? button('Sửa nội dung', () => void openShareContentEditDialog(share, onSaved), { variant: 'ghost' })
    : null;
}

export async function openShareContentEditDialog(share, onSaved) {
  const body = h('div', { class: 'stack share-dialog' }, loadingState());
  let closed = false;
  // A stray backdrop click must not throw away a half-made selection.
  const modal = openModal({ title: 'Sửa nội dung link', content: body, wide: true, dismissOnBackdrop: false, onClose: () => { closed = true; } });

  let content;
  let tasks;
  try {
    content = await api.get(`/api/shares/${enc(share.id)}/content`);
    tasks = asArray(await api.get(`/api/projects/${enc(content.projectId)}/tasks`), 'tasks');
  } catch (err) {
    clear(body).append(h('p', { class: 'field-note error', role: 'alert' }, err?.status === 404
      ? 'Link này đã hết hạn hoặc đã bị thu hồi.'
      : `Không tải được nội dung link: ${err?.message ?? err}`));
    if (err?.status === 404) await onSaved();
    return;
  }
  if (closed) return;

  let saving = false;
  const errorEl = h('p', { class: 'field-note error', role: 'alert', hidden: true });
  const saveBtn = button('Lưu', () => void save(), { variant: 'primary' });
  const form = createShareTaskSelectionForm({ tasks, presets: asArray(content, 'tasks'), onChange: refreshSave });
  clear(body).append(
    h('p', { class: 'field-note' }, 'Link và hạn giữ nguyên. Khi lưu, link hiển thị dữ liệu hiện tại của các mục được chọn.'),
    ...[missingWarning(asArray(content, 'missing'))].filter(Boolean),
    form.el,
    errorEl,
    h('div', { class: 'row end' }, button('Huỷ', modal.close, { variant: 'ghost' }), saveBtn));
  form.refresh();

  function refreshSave() {
    saveBtn.disabled = saving || !form.submittable();
  }

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  async function save() {
    const selection = form.validate();
    if (selection.error) return showError(selection.error);
    showError('');
    saving = true;
    refreshSave();
    try {
      await api.put(`/api/shares/${enc(share.id)}/content`, { tasks: selection.tasks });
      showToast('Đã cập nhật nội dung link', 'success');
      modal.close();
    } catch (err) {
      showError(`Không lưu được: ${err?.message ?? err}`);
    } finally {
      saving = false;
      refreshSave();
    }
    // Also after a failure: the link may have been revoked or expired meanwhile.
    await onSaved();
  }
}
