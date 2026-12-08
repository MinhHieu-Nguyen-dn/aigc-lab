/**
 * Sidebar project list and the task tab strip of the open project (each tab marks its kind).
 */
import { h, clear } from './dom-helpers.js';
import { state } from './app-state.js';
import { selectProject, selectTask, createTask, renameTask } from './navigation-controller.js';

// "Ad canvas" (WonderClip ad studio at /canvas/) is a separate page, so a plain link, not an SPA view.
function ensureAdCanvasLink(listEl) {
  const tools = listEl.closest('.sidebar')?.querySelector('.sidebar-tools');
  if (!tools || tools.querySelector('#open-ad-canvas')) return;
  tools.append(h('a', { id: 'open-ad-canvas', href: '/canvas/', class: 'nav-item nav-tool', style: 'text-decoration:none' },
    h('span', { class: 'nav-tool-icon', 'aria-hidden': 'true' }, '✦'), 'Ad canvas'));
}

export function renderSidebar(listEl) {
  ensureAdCanvasLink(listEl);
  clear(listEl);
  if (!state.projects.length) {
    listEl.append(h('li', { class: 'muted small sidebar-empty' }, 'No projects yet.'));
    return;
  }
  for (const project of state.projects) {
    const active = state.view === 'project' && project.id === state.projectId;
    listEl.append(h('li', {},
      h('button', {
        type: 'button', class: `nav-item${active ? ' active' : ''}`, title: project.name,
        'aria-current': active ? 'page' : null,
        onClick: () => { if (!active) void selectProject(project.id); },
      }, project.name)));
  }
}

export function renderTaskTabs(nav) {
  clear(nav);
  for (const task of state.tasks) {
    const active = task.id === state.taskId;
    const video = task.kind === 'video';
    nav.append(h('button', {
      type: 'button', role: 'tab', class: `tab${active ? ' active' : ''}`,
      'aria-selected': String(active), title: `${video ? 'Video' : 'Image'} task · double-click to rename`,
      onClick: () => { if (!active) void selectTask(task.id); },
      onDblclick: () => renameTask(task.id),
    },
    h('span', { class: `tab-kind kind-${video ? 'video' : 'image'}`, 'aria-hidden': 'true' }, video ? '▶' : '▣'),
    h('span', { class: 'visually-hidden' }, video ? 'Video task: ' : 'Image task: '),
    task.name));
  }
  nav.append(h('button', { type: 'button', class: 'tab tab-new', onClick: createTask }, '+ New task'));
}
