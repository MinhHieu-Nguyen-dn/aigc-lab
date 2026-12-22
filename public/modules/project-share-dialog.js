/**
 * "Chia sẻ" dialog of a project (deployed site only): tick several tasks, choose each task's own
 * fields and results, create one read-only link (POST /api/projects/:pid/shares) and copy it,
 * list the project's active links (GET /api/projects/:pid/shares) and revoke one
 * (DELETE /api/shares/:id). The link URL is returned only once, at creation.
 */
import { h, clear, button, emptyState } from './dom-helpers.js';
import { api, enc, asArray } from './api-client.js';
import { state } from './app-state.js';
import { openModal, confirmAction } from './modal-dialogs.js';
import { reportError, showToast } from './toast-notifications.js';
import { formatDateTime } from './format-helpers.js';
import { copyLink, expiryText } from './task-share-dialog.js';
import { createProjectShareTaskSection } from './project-share-task-section.js';

const COUNTDOWN_MS = 30_000;
/** Same caps the Worker enforces (MAX_SHARED_TASKS, MAX_SHARED_RESULTS, MAX_PROJECT_SHARED_RESULTS). */
const MAX_TASKS = 20;
const MAX_RESULTS_PER_TASK = 50;
const MAX_RESULTS_PER_LINK = 200;

/** Whether this deployment supports project share links (the Bun local server reports no such flag). */
export const projectShareAvailable = () => state.capabilities?.projectShare === true;

/** First limit the selection breaks, as a message, or '' when it is within every limit. */
function limitProblem(picked) {
  if (picked.length > MAX_TASKS) return `Mỗi link tối đa ${MAX_TASKS} task (đang chọn ${picked.length}).`;
  const heavy = picked.find((s) => s.selection().results.length > MAX_RESULTS_PER_TASK);
  if (heavy) return `Task "${heavy.task.name}" chọn quá ${MAX_RESULTS_PER_TASK} kết quả.`;
  const total = picked.reduce((n, s) => n + s.selection().results.length, 0);
  if (total > MAX_RESULTS_PER_LINK) return `Mỗi link tối đa ${MAX_RESULTS_PER_LINK} kết quả (đang chọn ${total}).`;
  return '';
}

export async function openProjectShareDialog(project) {
  const body = h('div', { class: 'stack share-dialog' });
  let timer = null;
  openModal({ title: `Chia sẻ project "${project.name}"`, content: body, wide: true, onClose: () => clearInterval(timer) });

  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  const errorEl = h('p', { class: 'field-note error', role: 'alert', hidden: true });
  const summary = h('p', { class: 'muted small project-share-summary' });
  const createdHost = h('div', { class: 'stack' });
  const activeList = h('ul', { class: 'share-active-list' });
  const createBtn = button('Tạo link', () => void create(), { variant: 'primary' });
  const sections = tasks.map((task) => createProjectShareTaskSection(task, updateSummary));

  body.append(
    tasks.length
      ? h('fieldset', { class: 'share-fieldset stack' },
        h('legend', { class: 'field-label' }, 'Task'),
        h('p', { class: 'field-note' }, 'Tick task cần chia sẻ, rồi chọn nội dung và kết quả của từng task.'),
        h('ul', { class: 'project-share-task-list' }, sections.map((s) => s.el)))
      : emptyState('Project chưa có task', 'Tạo task trước khi chia sẻ.'),
    summary,
    errorEl,
    h('div', { class: 'row end' }, createBtn),
    createdHost,
    h('section', { class: 'stack share-active' },
      h('h4', {}, 'Link project đang hoạt động'),
      h('p', { class: 'field-note' }, 'Link chỉ hiển thị một lần khi tạo. Mỗi link hết hạn sau 72 giờ; ảnh/video có thể hết hạn sớm hơn.'),
      activeList));

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  function updateSummary() {
    const picked = sections.filter((s) => s.included());
    const total = picked.reduce((n, s) => n + s.selection().results.length, 0);
    summary.textContent = `Đã chọn ${picked.length}/${MAX_TASKS} task · ${total}/${MAX_RESULTS_PER_LINK} kết quả`;
    const problem = limitProblem(picked);
    summary.classList.toggle('error', !!problem);
    createBtn.disabled = !picked.length || !!problem;
  }

  async function create() {
    const picked = sections.filter((s) => s.included());
    if (!picked.length) return showError('Chọn ít nhất một task để chia sẻ.');
    const broken = picked.find((s) => s.failed());
    if (broken) return showError(`Không tải được kết quả của task "${broken.task.name}". Bỏ chọn rồi chọn lại task để thử lại.`);
    if (picked.some((s) => !s.ready())) return showError('Đang tải kết quả của task, thử lại sau giây lát.');
    const problem = limitProblem(picked);
    if (problem) return showError(problem);
    const empty = picked.find((s) => { const sel = s.selection(); return !sel.results.length && !Object.values(sel.fields).some(Boolean); });
    if (empty) return showError(`Task "${empty.task.name}": chọn ít nhất một nội dung hoặc một kết quả.`);
    showError('');
    createBtn.disabled = true;
    try {
      const share = await api.post(`/api/projects/${enc(project.id)}/shares`, { tasks: picked.map((s) => s.selection()) });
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
      updateSummary();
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
    return h('li', { class: 'row between share-active-item' },
      h('div', { class: 'stack share-active-meta' },
        h('span', { class: 'small' }, `${share.id} · tạo ${formatDateTime(share.createdAt)}`),
        h('span', { class: 'muted small' }, `${Number(share.taskCount) || 0} task · ${Number(share.resultCount) || 0} kết quả${names ? ` · ${names}` : ''}`),
        h('span', { class: 'muted small share-expiry', dataset: { expiresAt: share.expiresAt ?? '' } }, expiryText(share.expiresAt))),
      button('Thu hồi', () => void revoke(share), { variant: 'ghost danger' }));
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

  updateSummary();
  timer = setInterval(() => {
    activeList.querySelectorAll('.share-expiry').forEach((el) => { el.textContent = expiryText(el.dataset.expiresAt); });
  }, COUNTDOWN_MS);
  await refreshActive();
}
