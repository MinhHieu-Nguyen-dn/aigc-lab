/**
 * Path-based URL scheme of the SPA (History API): path <-> route mapping plus `syncUrl`,
 * which mirrors the current navigation state into the address bar.
 *
 *   /                                       home (last remembered view, else first project)
 *   /projects/:pid                          project (opens its remembered or first task)
 *   /projects/:pid/tasks/:tid               task editor
 *   /projects/:pid/tasks/:tid/runs/:rid     task editor with a run selected
 *   /settings, /history, /leaderboard       standalone views
 *   /tools/image-translation, /tools/video-translation, /tools/transparency, /tools/pixel-diff
 */
import { state } from './app-state.js';

/** Standalone view name -> URL path. */
export const VIEW_PATHS = {
  settings: '/settings',
  history: '/history',
  leaderboard: '/leaderboard',
  'image-translation': '/tools/image-translation',
  'video-translation': '/tools/video-translation',
  'transparency-check': '/tools/transparency',
  'pixel-diff': '/tools/pixel-diff',
};

const seg = (id) => encodeURIComponent(id);

/** Canonical path for a navigation target ({ view, projectId, taskId, runId }). */
export function pathFor({ view, projectId, taskId, runId }) {
  if (VIEW_PATHS[view]) return VIEW_PATHS[view];
  if (!projectId) return '/';
  let path = `/projects/${seg(projectId)}`;
  if (taskId) {
    path += `/tasks/${seg(taskId)}`;
    if (runId) path += `/runs/${seg(runId)}`;
  }
  return path;
}

/**
 * Mirror the current view into the URL. `mode` is 'push' (user navigation, adds a Back entry),
 * 'replace' (restores, redirects and fallbacks) or 'none'. `runId` adds the selected-run segment.
 */
export function syncUrl(mode = 'push', runId = null) {
  if (mode !== 'push' && mode !== 'replace') return;
  const path = pathFor({ view: state.view, projectId: state.projectId, taskId: state.taskId, runId });
  if (window.location.pathname === path) return;
  if (mode === 'push') window.history.pushState(null, '', path);
  else window.history.replaceState(null, '', path);
}

function decode(part) {
  try { return decodeURIComponent(part); } catch { return null; }
}

/**
 * Parse a pathname into a route: { view: 'home' } | { view: <standalone> } |
 * { view: 'project', projectId, taskId?, runId? }. Unknown paths resolve to home.
 */
export function parsePath(pathname) {
  const clean = String(pathname || '/').replace(/\/+$/, '') || '/';
  for (const [view, path] of Object.entries(VIEW_PATHS)) {
    if (clean === path) return { view };
  }
  const parts = clean.split('/').slice(1).map(decode);
  const [root, projectId, tasksKey, taskId, runsKey, runId] = parts;
  if (root !== 'projects' || !projectId) return { view: 'home' };
  // Malformed tails fall back to the deepest valid parent (task, else project).
  if (tasksKey !== 'tasks' || !taskId) return { view: 'project', projectId };
  if (runsKey !== 'runs' || !runId || parts.length !== 6) return { view: 'project', projectId, taskId };
  return { view: 'project', projectId, taskId, runId };
}
