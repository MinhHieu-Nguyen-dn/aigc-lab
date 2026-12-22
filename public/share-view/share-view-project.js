/**
 * Project link (snapshot v2) in the share viewer: header with the project name, a task sidebar
 * on the left (a dropdown below 900 px) and, for the chosen task, the same input | result halves
 * as a task link. Switching task re-renders only the content area. All text goes through textContent.
 */
import { h, clear } from '../modules/dom-helpers.js';
import { kindBadge, shareHeader, taskPanes } from './share-view-task-panes.js';

/** Results shared for one task, across its groups. */
const resultCount = (task) => (Array.isArray(task.groups) ? task.groups : []).reduce((n, g) => n + (Array.isArray(g.results) ? g.results.length : 0), 0);

export function renderProjectSnapshot(root, snapshot) {
  const name = String(snapshot.projectName ?? 'Project');
  document.title = `${name} · Chỉ xem`;
  const tasks = snapshot.tasks.filter((t) => t && typeof t === 'object');
  const content = h('div', { class: 'share-project-content' });
  const buttons = [];
  const select = h('select', { class: 'share-task-select', 'aria-label': 'Chọn task' });

  tasks.forEach((task, i) => {
    const label = String(task.taskName ?? `Task ${i + 1}`);
    const count = resultCount(task);
    buttons.push(h('button', {
      type: 'button', class: 'share-task-link',
      onClick: () => show(i),
    }, h('span', { class: 'share-task-link-name' }, label), h('span', { class: 'muted small' }, `${count} kết quả`)));
    select.append(h('option', { value: String(i) }, label));
  });
  select.addEventListener('change', () => show(Number(select.value)));

  function show(index) {
    const task = tasks[index];
    if (!task) return;
    buttons.forEach((b, i) => {
      b.classList.toggle('active', i === index);
      if (i === index) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
    select.value = String(index);
    clear(content).append(
      h('div', { class: 'share-task-bar row' },
        h('h2', {}, String(task.taskName ?? `Task ${index + 1}`)),
        kindBadge(task.kind)),
      taskPanes(task.groups));
  }

  clear(root).append(
    shareHeader(name, h('span', { class: 'badge' }, `${tasks.length} task`), snapshot.expiresAt),
    h('div', { class: 'share-project' },
      h('nav', { class: 'share-task-nav', 'aria-label': 'Task' }, buttons),
      h('div', { class: 'share-task-picker' }, select),
      content));
  if (tasks.length) show(0);
  else content.append(h('p', { class: 'muted share-message' }, 'Không có dữ liệu.'));
}
