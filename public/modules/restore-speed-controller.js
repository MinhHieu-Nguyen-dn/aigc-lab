/**
 * After a slowed edit finishes: bring the model's slow video back to the source's length and sound
 * in this browser, and store that file as the result. Runs once per result, one at a time (each
 * holds two videos in memory); a failure stays visible until the user retries. If the page closes
 * midway, the result still waits on the server and is picked up when its task is opened again.
 */
import { api, enc } from './api-client.js';
import { reportError, showToast } from './toast-notifications.js';
import { fetchVideoBytes, videoBlob } from './video-file-transfer.js';
import { restoreSpeedMp4, videoSeconds } from './video-retime.js';

/** `runId|modelKey` -> {text} while working, {text, saved} once stored, {error} after a failure. */
const jobs = new Map();
let queue = Promise.resolve();
let listeners = { onRun: () => {}, onChange: () => {} };

const jobKey = (runId, modelKey) => `${runId}|${modelKey}`;

/** The slow model output of a result that still waits for its speed restore, or null. */
export function pendingRestore(result) {
  const video = result?.status === 'ok' ? result.videos?.[0] : null;
  return video?.restore ? video : null;
}

/** Progress of a result's restore: {text} | {error} | null. */
export const restoreState = (runId, modelKey) => jobs.get(jobKey(runId, modelKey)) ?? null;

/** `onRun(run)` receives the updated run after a restore; `onChange()` fires on every progress step. */
export function connectSpeedRestore({ onRun, onChange }) {
  listeners = { onRun, onChange };
}

async function restore(run, result, progress) {
  const video = pendingRestore(result);
  const sourceUrl = run.inputs?.slow?.sourceUrl;
  if (!sourceUrl) throw new Error('This run does not name its source video.');
  if (video.expired) throw new Error('The edited video expired before its speed was restored. Run the edit again.');
  progress('Downloading the edited video…');
  const edited = await fetchVideoBytes(video.url, 'The edited video');
  const source = await fetchVideoBytes(sourceUrl, 'The source video');
  progress('Restoring the original speed and sound…');
  const final = restoreSpeedMp4(edited, source, video.restore.factor);
  // The final video's own length: it differs from the source when the model cut or extended the edit.
  const seconds = videoSeconds(final);
  const expected = videoSeconds(source);
  if (Math.abs(seconds - expected) > 0.1) {
    showToast(`The model's edit is not ${video.restore.factor}× the source length, so the final video is ${seconds.toFixed(1)} s instead of ${expected.toFixed(1)} s.`, 'error');
  }
  progress('Saving the final video…');
  return api.post(
    `/api/runs/${enc(run.id)}/results/${enc(result.modelKey)}/final?durationSec=${seconds}`,
    videoBlob(final));
}

function enqueue(run, result) {
  const key = jobKey(run.id, result.modelKey);
  const progress = (text) => { jobs.set(key, { text }); listeners.onChange(); };
  progress('Waiting to restore the original speed…');
  queue = queue.then(async () => {
    try {
      const updated = await restore(run, result, progress);
      // The entry stays, so a run read just before the upload cannot start the work again.
      jobs.set(key, { text: 'Loading the final video…', saved: true });
      listeners.onRun(updated);
    } catch (err) {
      console.error('Speed restore failed', err);
      jobs.set(key, { error: err?.message ?? String(err) });
    }
    listeners.onChange();
  });
  return queue;
}

/** `run` was read just before a final video of it was stored: read it again. */
async function refresh(run) {
  try {
    listeners.onRun(await api.get(`/api/runs/${enc(run.id)}`));
    listeners.onChange();
  } catch (err) { reportError(err, 'Could not load the final video'); }
}

/** Starts the restore of every result of `run` that waits for one and was not tried on this page yet. */
export async function restoreFinishedResults(run) {
  const waiting = (run?.results ?? []).filter((result) => pendingRestore(result));
  const job = (result) => restoreState(run.id, result.modelKey);
  const started = waiting.filter((result) => !job(result)).map((result) => enqueue(run, result));
  if (waiting.some((result) => job(result)?.saved)) await refresh(run);
  await Promise.all(started);
}

/** Tries a failed restore again. */
export function retryRestore(run, result) {
  return restoreState(run.id, result.modelKey)?.error ? enqueue(run, result) : Promise.resolve();
}
