/**
 * Navigation + CRUD controller for projects, tasks and the settings view.
 * Mutates app state, emits 'projects' / 'main' so views re-render, and mirrors the view into
 * the URL. Navigation functions take `history`: 'push' (default), 'replace' or 'none'.
 */
import { state, emit, memory, currentProject } from './app-state.js';
import { api, enc, asArray, sortRefs } from './api-client.js';
import { reportError, showToast } from './toast-notifications.js';
import { flushAutosave } from './task-autosave.js';
import { promptText, promptNewTask, confirmAction } from './modal-dialogs.js';
import { syncUrl } from './url-routes.js';

export async function loadCatalog() {
  const data = await api.get('/api/catalog');
  state.catalog = {
    models: Array.isArray(data?.models) ? data.models : [],
    refTemplate: typeof data?.refTemplate === 'string' ? data.refTemplate : 'image {n}',
  };
  emit('catalog');
}

export async function loadProjects() {
  state.projects = asArray(await api.get('/api/projects'), 'projects');
  emit('projects');
}

function resetTaskState() {
  state.taskId = null;
  state.task = null;
  state.runs = [];
  state.runsTaskId = null;
  state.selectedRunId = null;
}

/** Views that are not tied to a project; each is remembered and restored on reload. */
export const STANDALONE_VIEWS = ['settings', 'history', 'leaderboard', 'image-translation', 'video-translation', 'transparency-check', 'pixel-diff'];

/** Switch the main area to a standalone view (settings, history or a tool). */
export async function openView(view, { history = 'push' } = {}) {
  await flushAutosave();
  const changed = state.view !== view;
  state.view = view;
  memory.setLastView({ view, projectId: state.projectId });
  syncUrl(history);
  emit('projects');
  emit('main');
  // A new view starts at the top instead of inheriting the previous view's scroll offset.
  if (changed) window.scrollTo(0, 0);
}

export const openSettings = () => openView('settings');
export const openHistory = () => openView('history');
export const openLeaderboard = () => openView('leaderboard');
export const openImageTranslation = () => openView('image-translation');
export const openVideoTranslation = () => openView('video-translation');

/** Open a project and show `taskId` if it belongs to it, else its last open (or first) task. */
export async function selectProject(projectId, { taskId = null, runId = null, history = 'push' } = {}) {
  await flushAutosave();
  state.view = 'project';
  state.projectId = projectId;
  state.tasks = [];
  state.tasksLoading = true;
  resetTaskState();
  memory.setLastView({ view: 'project', projectId });
  syncUrl(history);
  emit('projects');
  emit('main');
  try {
    const tasks = asArray(await api.get(`/api/projects/${enc(projectId)}/tasks`), 'tasks');
    if (state.projectId !== projectId) return;
    state.tasks = tasks;
  } catch (err) {
    reportError(err, 'Could not load tasks');
  } finally {
    state.tasksLoading = false;
  }
  // The user may have navigated elsewhere while the task list was loading.
  if (state.view !== 'project' || state.projectId !== projectId) return;
  const requested = state.tasks.find((t) => t.id === taskId);
  const remembered = memory.getLastTask(projectId);
  const target = requested ?? state.tasks.find((t) => t.id === remembered) ?? state.tasks[0];
  // The automatic task pick refines the project URL instead of adding another Back entry.
  if (target) await selectTask(target.id, { runId: requested ? runId : null, history: history === 'none' ? 'none' : 'replace' });
  else emit('main');
}

/** Load a task fully (with refs) and show it in the editor; `runId` preselects one of its runs. */
export async function selectTask(taskId, { runId = null, history = 'push' } = {}) {
  await flushAutosave();
  resetTaskState();
  state.taskId = taskId;
  state.taskLoading = true;
  memory.setLastTask(state.projectId, taskId);
  syncUrl(history, runId);
  emit('main');
  try {
    const task = await api.get(`/api/tasks/${enc(taskId)}`);
    if (state.taskId !== taskId) return;
    task.refs = sortRefs(task.refs);
    task.models = Array.isArray(task.models) ? task.models : [];
    task.kind = task.kind === 'video' ? 'video' : 'image'; // rows created before video tasks are images
    state.task = task;
  } catch (err) {
    reportError(err, 'Could not load task');
  } finally {
    if (state.taskId === taskId) state.taskLoading = false;
  }
  if (state.taskId !== taskId) return;
  emit('main');
  // Mounting the workspace clears the run selection and starts loading runs; selecting the
  // requested run now lets that load keep it (an unknown run falls back to the newest one).
  if (runId && state.task) state.selectedRunId = runId;
}

export async function createProject() {
  const name = await promptText({ title: 'New project', label: 'Project name', initial: 'Untitled project', confirmLabel: 'Create' });
  if (!name) return;
  try {
    const project = await api.post('/api/projects', { name });
    state.projects.push(project);
    await selectProject(project.id);
  } catch (err) { reportError(err, 'Could not create project'); }
}

export async function renameProject(projectId) {
  const project = state.projects.find((p) => p.id === projectId);
  const name = await promptText({ title: 'Rename project', label: 'Project name', initial: project?.name ?? '' });
  if (!name || !project) return;
  try {
    const updated = await api.patch(`/api/projects/${enc(projectId)}`, { name });
    project.name = updated?.name ?? name;
    emit('projects');
    emit('main');
  } catch (err) { reportError(err, 'Could not rename project'); }
}

export async function deleteProject(projectId) {
  const project = state.projects.find((p) => p.id === projectId);
  const ok = await confirmAction({
    title: 'Delete project',
    message: `Delete "${project?.name ?? 'this project'}" with all its tasks, reference images and generated images? This cannot be undone.`,
  });
  if (!ok) return;
  try {
    await flushAutosave();
    await api.del(`/api/projects/${enc(projectId)}`);
    state.projects = state.projects.filter((p) => p.id !== projectId);
    showToast('Project deleted', 'success');
    if (state.projects[0]) await selectProject(state.projects[0].id, { history: 'replace' });
    else { state.projectId = null; state.tasks = []; resetTaskState(); syncUrl('replace'); emit('projects'); emit('main'); }
  } catch (err) { reportError(err, 'Could not delete project'); }
}

export async function createTask() {
  const project = currentProject();
  if (!project) return;
  const answer = await promptNewTask({ initial: `Task ${state.tasks.length + 1}` });
  if (!answer) return;
  try {
    const task = await api.post(`/api/projects/${enc(project.id)}/tasks`, { name: answer.name, kind: answer.kind });
    state.tasks.push(task);
    await selectTask(task.id);
  } catch (err) { reportError(err, 'Could not create task'); }
}

export async function renameTask(taskId) {
  const entry = state.tasks.find((t) => t.id === taskId);
  const name = await promptText({ title: 'Rename task', label: 'Task name', initial: entry?.name ?? '' });
  if (!name || !entry) return;
  try {
    await flushAutosave();
    const updated = await api.patch(`/api/tasks/${enc(taskId)}`, { name });
    entry.name = updated?.name ?? name;
    if (state.task?.id === taskId) state.task.name = entry.name;
    emit('main');
  } catch (err) { reportError(err, 'Could not rename task'); }
}

export async function deleteTask(taskId) {
  const entry = state.tasks.find((t) => t.id === taskId);
  const ok = await confirmAction({
    title: 'Delete task',
    message: `Delete "${entry?.name ?? 'this task'}" with its reference images and run history? This cannot be undone.`,
  });
  if (!ok) return;
  try {
    await flushAutosave();
    await api.del(`/api/tasks/${enc(taskId)}`);
    const index = state.tasks.findIndex((t) => t.id === taskId);
    state.tasks = state.tasks.filter((t) => t.id !== taskId);
    showToast('Task deleted', 'success');
    const next = state.tasks[Math.min(index, state.tasks.length - 1)];
    if (next) await selectTask(next.id, { history: 'replace' });
    else { resetTaskState(); syncUrl('replace'); emit('main'); }
  } catch (err) { reportError(err, 'Could not delete task'); }
}
