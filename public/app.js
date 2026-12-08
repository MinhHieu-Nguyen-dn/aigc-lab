/**
 * Image Model Lab frontend entry point: wires the sidebar, main-area router and
 * global drag/drop guards, then loads the catalog + projects and restores the last view.
 */
import { state, on, memory } from './modules/app-state.js';
import { clear } from './modules/dom-helpers.js';
import { reportError } from './modules/toast-notifications.js';
import { flushAutosave } from './modules/task-autosave.js';
import { renderSidebar } from './modules/sidebar-and-task-tabs.js';
import { mountSettingsView, mountProjectView } from './modules/main-views.js';
import { mountHistoryView } from './modules/history-view.js';
import { mountLeaderboardView } from './modules/leaderboard-view.js';
import { mountImageTranslationView } from './modules/image-translation-view.js';
import { mountVideoTranslationView } from './modules/video-translation-view.js';
import {
  loadCatalog, loadProjects, selectProject, openView, createProject, STANDALONE_VIEWS,
} from './modules/navigation-controller.js';

const projectList = document.getElementById('project-list');
const main = document.getElementById('main');

/** Standalone views: sidebar button id -> mount function. */
const VIEWS = {
  settings: { button: 'open-settings', mount: mountSettingsView },
  history: { button: 'open-history', mount: mountHistoryView },
  leaderboard: { button: 'open-leaderboard', mount: mountLeaderboardView },
  'image-translation': { button: 'open-image-translation', mount: mountImageTranslationView },
  'video-translation': { button: 'open-video-translation', mount: mountVideoTranslationView },
};
let disposeMain = null;

function renderMain() {
  try { disposeMain?.(); } catch (err) { console.error('Dispose failed', err); }
  disposeMain = null;
  clear(main);
  const view = VIEWS[state.view];
  disposeMain = view ? view.mount(main) : mountProjectView(main);
}

on('projects', () => {
  renderSidebar(projectList);
  for (const [name, { button }] of Object.entries(VIEWS)) {
    const el = document.getElementById(button);
    const active = state.view === name;
    el.classList.toggle('active', active);
    if (active) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  }
});
on('main', renderMain);

document.getElementById('new-project').addEventListener('click', () => void createProject());
for (const [name, { button }] of Object.entries(VIEWS)) {
  document.getElementById(button).addEventListener('click', () => void openView(name));
}

// Dropping a file outside a drop zone must not navigate the page away.
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });

// Best-effort save of pending edits when the tab is hidden or closed.
document.addEventListener('visibilitychange', () => { if (document.hidden) void flushAutosave(); });
window.addEventListener('pagehide', () => void flushAutosave());

async function boot() {
  renderSidebar(projectList);
  renderMain();
  const results = await Promise.allSettled([loadCatalog(), loadProjects()]);
  results.forEach((r, i) => {
    if (r.status === 'rejected') reportError(r.reason, i === 0 ? 'Could not load model catalog' : 'Could not load projects');
  });
  const last = memory.getLastView();
  const remembered = state.projects.find((p) => p.id === last?.projectId);
  if (remembered) state.projectId = remembered.id;
  if (STANDALONE_VIEWS.includes(last?.view)) await openView(last.view);
  else if (remembered) await selectProject(remembered.id);
  else if (state.projects[0]) await selectProject(state.projects[0].id);
  else renderMain();
}

void boot();
