/**
 * Task workspace: toolbar (name, kind, autosave status, share/rename/delete), editor form and results.
 * The share button appears only where the deployment reports the taskShare capability.
 * Video tasks mount the video editor and compile view; image tasks keep the image editor.
 * Returns a dispose function that unsubscribes listeners.
 */
import { h, button } from './dom-helpers.js';
import { state, on } from './app-state.js';
import { setAutosaveStatusListener } from './task-autosave.js';
import { createTaskEditorForm } from './task-editor-form.js';
import { createRunResultsView } from './run-results-view.js';
import { startRun, loadRuns } from './run-controller.js';
import { openCompileRequest } from './compile-request-view.js';
import { createVideoTaskEditorForm } from './video-task-editor-form.js';
import { openVideoCompileRequest } from './video-compile-request-view.js';
import { applyRunInputs } from './rerun-with-inputs.js';
import { renameTask, deleteTask } from './navigation-controller.js';
import { openTaskShareDialog, taskShareAvailable } from './task-share-dialog.js';

const SAVE_LABELS = { dirty: 'Unsaved changes…', saving: 'Saving…', saved: 'All changes saved', error: 'Save failed (will retry)' };

export function mountTaskWorkspace(host, task) {
  const saveStatus = h('span', { class: 'save-status small', 'aria-live': 'polite' }, 'All changes saved');
  setAutosaveStatusListener((status) => {
    saveStatus.textContent = SAVE_LABELS[status] ?? '';
    saveStatus.dataset.state = status;
  });

  const isVideo = task.kind === 'video';
  const form = isVideo
    ? createVideoTaskEditorForm(task, { onRun: (opts) => startRun(task, opts), onCompile: () => openVideoCompileRequest(task) })
    : createTaskEditorForm(task, { onRun: () => startRun(task), onCompile: () => openCompileRequest(task) });
  const results = createRunResultsView({ onRerun: (run) => applyRunInputs(task, run) });

  host.append(
    h('div', { class: 'task-toolbar row between' },
      h('div', { class: 'row' }, h('h2', {}, task.name),
        h('span', { class: `badge kind-badge kind-${isVideo ? 'video' : 'image'}` }, isVideo ? 'Video task' : 'Image task'), saveStatus),
      h('div', { class: 'row' },
        taskShareAvailable()
          ? button('Chia sẻ', () => void openTaskShareDialog(task), { title: 'Tạo link chỉ xem cho task này' })
          : null,
        button('Rename task', () => renameTask(task.id), { variant: 'ghost' }),
        button('Delete task', () => deleteTask(task.id), { variant: 'ghost danger' }))),
    h('section', { class: 'panel' }, form.el),
    results.el);

  const offRuns = on('runs', results.render);
  if (state.runsTaskId !== task.id) {
    state.runs = [];
    state.runsTaskId = task.id;
    state.selectedRunId = null;
    state.runsLoading = true;
    results.render();
    void loadRuns(task.id).finally(() => {
      if (state.runsTaskId !== task.id) return;
      state.runsLoading = false;
      results.render();
    });
  } else {
    results.render();
  }

  return () => {
    offRuns();
    form.dispose();
    setAutosaveStatusListener(null);
  };
}
