/**
 * Runs: start (POST /api/tasks/:tid/runs), load history, and poll GET /api/runs/:rid until
 * status is "done" and no result is still pending/running: about every second for image runs,
 * every 3 s for video runs (they can take minutes). Polling continues across task switches;
 * results only update state when the run belongs to the task currently shown.
 */
import { state, emit } from './app-state.js';
import { api, enc, asArray } from './api-client.js';
import { reportError, showToast } from './toast-notifications.js';
import { flushAutosave } from './task-autosave.js';
import { syncUrl } from './url-routes.js';
import { connectSpeedRestore, restoreFinishedResults } from './restore-speed-controller.js';
import { uploadSlowedReference } from './slowed-reference-upload.js';

const polling = new Set();
const stepping = new Set();
/** Tasks whose run is being prepared or submitted, so a second click cannot start another. */
const starting = new Set();

/** Free-plan deployments execute one model per step request; the poll loop drives them. */
async function driveStep(runId) {
  if (stepping.has(runId)) return;
  stepping.add(runId);
  try {
    const run = await api.post(`/api/runs/${enc(runId)}/step`, {});
    upsertRun(run);
    emit('runs');
  } catch { /* the poll loop surfaces errors */ } finally {
    stepping.delete(runId);
  }
}
const MAX_POLL_FAILURES = 10;
const IMAGE_POLL_MS = 1000;
const VIDEO_POLL_MS = 3000;

/** Rated outputs of a result: `videos` for video results, otherwise `images`. */
export function ratedItems(result) {
  return Array.isArray(result?.videos) && result.videos.length ? result.videos : (result?.images ?? []);
}

const isVideoRun = (run) => run?.kind === 'video' || (run?.results ?? []).some((r) => Array.isArray(r.videos) && r.videos.length);
const isFinished = (run) => run.status === 'done' && !(run.results ?? []).some((r) => r.status === 'pending' || r.status === 'running');

/** Ratings saved this session, so a poll response read before the save cannot revert them. */
const savedRatings = new Map();
const ratingKey = (runId, modelKey, index) => `${runId}|${modelKey}|${index}`;

function applySavedRatings(run) {
  for (const result of run.results ?? []) {
    ratedItems(result).forEach((image, index) => {
      const key = ratingKey(run.id, result.modelKey, index);
      if (!savedRatings.has(key)) return;
      const rating = savedRatings.get(key);
      if (rating) image.rating = rating;
      else delete image.rating;
    });
  }
}

function upsertRun(run) {
  if (!run || state.runsTaskId !== run.taskId) return;
  applySavedRatings(run);
  const index = state.runs.findIndex((r) => r.id === run.id);
  if (index >= 0) state.runs[index] = run;
  else state.runs.unshift(run);
}

connectSpeedRestore({ onRun: upsertRun, onChange: () => emit('runs') });

function summarize(run) {
  const results = run.results ?? [];
  const ok = results.filter((r) => r.status === 'ok').length;
  return { ok, failed: results.length - ok, total: results.length };
}

/**
 * Mirror a saved rating into the loaded run history. Cards are reused across polls, so the
 * image object a card mutated may no longer be the one held in state.runs.
 */
export function recordRating(runId, modelKey, index, rating) {
  savedRatings.set(ratingKey(runId, modelKey, index), rating);
  const result = state.runs.find((r) => r.id === runId)?.results?.find((r) => r.modelKey === modelKey);
  const image = result ? ratedItems(result)[index] : undefined;
  if (!image) return;
  if (rating) image.rating = rating;
  else delete image.rating;
}

export function pollRun(runId, { video = false } = {}) {
  if (polling.has(runId)) return;
  polling.add(runId);
  let failures = 0;
  let interval = video ? VIDEO_POLL_MS : IMAGE_POLL_MS;
  const tick = async () => {
    try {
      const run = await api.get(`/api/runs/${enc(runId)}`);
      failures = 0;
      upsertRun(run);
      emit('runs');
      void restoreFinishedResults(run);
      if (isVideoRun(run)) interval = VIDEO_POLL_MS;
      if (!isFinished(run) && state.capabilities?.runDriver === 'client') void driveStep(runId);
      if (isFinished(run)) {
        polling.delete(runId);
        const { ok, failed, total } = summarize(run);
        showToast(`Run finished: ${ok}/${total} model${total === 1 ? '' : 's'} succeeded${failed ? `, ${failed} failed` : ''}.`,
          failed && !ok ? 'error' : 'success');
        return;
      }
    } catch (err) {
      if (err?.status === 404) { // run (or its task/project) was deleted: nothing left to watch
        polling.delete(runId);
        return;
      }
      failures += 1;
      if (failures === 1) reportError(err, 'Lost contact while checking run status (retrying)');
      if (failures >= MAX_POLL_FAILURES) {
        polling.delete(runId);
        showToast('Stopped checking run status. Reopen the task to refresh.', 'error');
        return;
      }
    }
    setTimeout(tick, failures ? Math.min(1000 * 2 ** failures, 8000) : interval);
  };
  setTimeout(tick, interval);
}

/** Load run history for a task (newest first) and resume polling unfinished runs. */
export async function loadRuns(taskId) {
  try {
    const runs = asArray(await api.get(`/api/tasks/${enc(taskId)}/runs`), 'runs');
    if (state.runsTaskId !== taskId) return;
    state.runs = runs;
    if (!runs.some((r) => r.id === state.selectedRunId)) state.selectedRunId = runs[0]?.id ?? null;
    // Reflect the selection (requested run kept, or newest-run fallback) in the address bar so a
    // deep link to an unknown run no longer leaves a stale /runs/<unknown> segment behind.
    syncUrl('replace', state.selectedRunId);
    runs.filter((r) => !isFinished(r)).forEach((r) => pollRun(r.id, { video: isVideoRun(r) }));
    // Results whose page was closed before their speed restore finished.
    runs.forEach((r) => void restoreFinishedResults(r));
  } catch (err) {
    reportError(err, 'Could not load run history');
  }
}

/**
 * Save pending edits, upload the slowed reference when the edit uses one, start a run for the
 * selected models, select it and poll it. `onProgress` receives the preparation step shown to the user.
 */
export async function startRun(task, { onProgress } = {}) {
  if (starting.has(task.id)) return;
  starting.add(task.id);
  try {
    await submitRun(task, onProgress);
  } finally {
    starting.delete(task.id);
  }
}

async function submitRun(task, onProgress) {
  if (!(task.models ?? []).length) {
    showToast('Select at least one model to run.', 'error');
    return;
  }
  if ((await flushAutosave()) === false) {
    showToast('Task changes could not be saved, so the run was not started.', 'error');
    return;
  }
  try {
    await uploadSlowedReference(task, onProgress);
    const run = await api.post(`/api/tasks/${enc(task.id)}/runs`, { models: task.models });
    upsertRun(run);
    state.selectedRunId = run.id;
    emit('runs');
    if (!isFinished(run)) pollRun(run.id, { video: isVideoRun(run) || task.kind === 'video' });
  } catch (err) {
    reportError(err, 'Run could not be started');
  }
}
