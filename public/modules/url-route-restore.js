/**
 * Restores the view from the address bar: on first load (deep links) and on Back/Forward.
 * Ids that no longer exist fall back to the nearest valid parent and the URL is corrected
 * in place (replaceState) so the address bar never points at a missing entity.
 */
import { state, emit, memory } from './app-state.js';
import { parsePath, syncUrl } from './url-routes.js';
import { openView, selectProject, selectTask, STANDALONE_VIEWS } from './navigation-controller.js';
import { reportError } from './toast-notifications.js';

const restore = { history: 'replace' };

/** Home: the last remembered view, else the remembered or first project, else the empty state. */
async function openHome() {
  const last = memory.getLastView();
  const remembered = state.projects.find((p) => p.id === last?.projectId);
  if (remembered) state.projectId = remembered.id;
  if (STANDALONE_VIEWS.includes(last?.view)) return openView(last.view, restore);
  const project = remembered ?? state.projects[0];
  if (project) return selectProject(project.id, restore);
  state.view = 'project';
  state.projectId = null;
  syncUrl('replace');
  emit('projects');
  emit('main');
}

/** Show the view described by `pathname` (defaults to the current location). */
export async function applyLocation(pathname = window.location.pathname) {
  const route = parsePath(pathname);
  if (STANDALONE_VIEWS.includes(route.view)) return openView(route.view, restore);
  if (route.view !== 'project' || !state.projects.some((p) => p.id === route.projectId)) return openHome();

  const sameProject = state.view === 'project' && state.projectId === route.projectId && !state.tasksLoading;
  if (!sameProject) return selectProject(route.projectId, { taskId: route.taskId, runId: route.runId, ...restore });
  // Same project already open: switch task in place instead of reloading the task list.
  if (route.taskId && route.taskId !== state.taskId && state.tasks.some((t) => t.id === route.taskId)) {
    return selectTask(route.taskId, { runId: route.runId, ...restore });
  }
  if (route.runId && route.taskId === state.taskId) {
    if (state.runs.some((r) => r.id === route.runId)) {
      state.selectedRunId = route.runId;
      emit('runs');
      return;
    }
    // Runs are still loading: keep the requested selection and leave the URL untouched. loadRuns
    // keeps it when the run exists, or falls back to the newest run and corrects the URL itself.
    if (state.runsLoading) {
      state.selectedRunId = route.runId;
      emit('runs');
      return;
    }
  }
  // Nothing to change, or an unknown task/run of this project: keep the view, fix the URL.
  syncUrl('replace');
}

/** Follow Back/Forward navigation. */
export function startUrlRouting() {
  window.addEventListener('popstate', () => {
    applyLocation().catch((err) => reportError(err, 'Could not open this page'));
  });
}
