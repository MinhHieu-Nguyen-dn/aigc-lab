/**
 * Job list state for one translation tool (image or video): loads GET /api/translations?kind=…,
 * tracks the selected job, polls while any job is running and deletes jobs after confirmation.
 * Poll modes: 'detail' re-fetches each running job (GET /api/translations/:id), 'list' re-fetches
 * the whole list. `onChange` fires after every state change; `dispose()` stops all timers.
 */
import { api, enc, asArray } from './api-client.js';
import { state } from './app-state.js';
import { reportError, showToast } from './toast-notifications.js';
import { confirmAction } from './modal-dialogs.js';

export function createTranslationJobsController({ kind, pollMs, pollMode, onChange }) {
  const ctl = { jobs: [], selectedId: null, loading: true, loadError: null };
  let timer = null;
  let disposed = false;

  const notify = () => { if (!disposed) onChange(ctl); };
  const stepping = new Set();

  /** Client-driven deployments advance one job unit per step request. */
  function driveSteps() {
    if (state.capabilities?.runDriver !== 'client') return;
    for (const job of ctl.jobs.filter((j) => j.status === 'running')) {
      if (stepping.has(job.id)) continue;
      stepping.add(job.id);
      api.post(`/api/translations/${enc(job.id)}/step`, {})
        .then((fresh) => { if (fresh?.id && !disposed && ctl.jobs.some((j) => j.id === fresh.id)) { replace(fresh); notify(); } })
        .catch(() => { /* poll surfaces errors */ })
        .finally(() => stepping.delete(job.id));
    }
  }
  const hasRunning = () => ctl.jobs.some((j) => j.status === 'running');

  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!disposed && hasRunning()) timer = setTimeout(() => void poll(), pollMs);
  }

  function replace(job) {
    const i = ctl.jobs.findIndex((j) => j.id === job.id);
    if (i >= 0) ctl.jobs[i] = job; else ctl.jobs.unshift(job);
  }

  async function poll() {
    try {
      if (pollMode === 'list') {
        ctl.jobs = asArray(await api.get(`/api/translations?kind=${enc(kind)}`), 'jobs');
      } else {
        const running = ctl.jobs.filter((j) => j.status === 'running');
        const gone = new Set();
        const fresh = await Promise.all(running.map((j) => api.get(`/api/translations/${enc(j.id)}`).catch((err) => {
          if (err?.status === 404) gone.add(j.id); // deleted elsewhere: stop tracking it
          return null;
        })));
        if (gone.size) ctl.jobs = ctl.jobs.filter((j) => !gone.has(j.id));
        // Only update jobs still listed, so a poll racing a delete cannot resurrect the deleted job.
        fresh.filter((job) => job && ctl.jobs.some((j) => j.id === job.id)).forEach(replace);
      }
      if (disposed) return;
      notify();
      driveSteps();
    } catch (err) {
      console.error('Translation poll failed', err); // transient; the next tick retries
    }
    schedule();
  }

  ctl.load = async () => {
    ctl.loading = true;
    ctl.loadError = null;
    notify();
    try {
      ctl.jobs = asArray(await api.get(`/api/translations?kind=${enc(kind)}`), 'jobs');
      if (!ctl.jobs.some((j) => j.id === ctl.selectedId)) ctl.selectedId = ctl.jobs[0]?.id ?? null;
    } catch (err) {
      ctl.loadError = err;
    } finally {
      ctl.loading = false;
    }
    notify();
    schedule();
  };

  ctl.selected = () => ctl.jobs.find((j) => j.id === ctl.selectedId) ?? null;

  ctl.select = (id) => {
    if (ctl.selectedId === id) return;
    ctl.selectedId = id;
    notify();
  };

  /** A freshly submitted job (202 response) becomes the selected one and starts polling. */
  ctl.add = (job) => {
    if (!job?.id) return;
    replace(job);
    ctl.selectedId = job.id;
    notify();
    schedule();
    driveSteps();
  };

  ctl.remove = async (id) => {
    const ok = await confirmAction({
      title: 'Delete translation',
      message: 'Delete this translation job and its downloaded files? This cannot be undone.',
    });
    if (!ok || disposed) return;
    try {
      await api.del(`/api/translations/${enc(id)}`);
      const index = ctl.jobs.findIndex((j) => j.id === id);
      ctl.jobs = ctl.jobs.filter((j) => j.id !== id);
      if (ctl.selectedId === id) ctl.selectedId = ctl.jobs[Math.min(index, ctl.jobs.length - 1)]?.id ?? null;
      showToast('Translation deleted', 'success');
      notify();
    } catch (err) { reportError(err, 'Could not delete translation'); }
  };

  ctl.dispose = () => {
    disposed = true;
    clearTimeout(timer);
  };

  return ctl;
}
