/**
 * Unit tests for run-URL synchronization (public/modules/url-route-restore.js + run-controller.js).
 * Back/Forward to a run URL while runs are still loading must not drop the run segment, and an
 * unknown-run deep link must correct the URL to the run actually shown after the fallback.
 * Browser globals (window.location/history, fetch) are stubbed; the modules touch them only at call time.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { state } from '../public/modules/app-state.js';
import { applyLocation } from '../public/modules/url-route-restore.js';
import { loadRuns } from '../public/modules/run-controller.js';

const historyCalls = [];
let runsResponse = [];
// Bun shares globalThis across test files in one process; restore the real globals afterwards so
// the stubbed fetch/window here never leak into the API tests.
const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;

function setPath(pathname) {
  window.location.pathname = pathname;
}

afterAll(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

beforeAll(() => {
  globalThis.window = {
    location: { pathname: '/' },
    history: {
      pushState: (_s, _t, path) => { historyCalls.push(['push', path]); window.location.pathname = path; },
      replaceState: (_s, _t, path) => { historyCalls.push(['replace', path]); window.location.pathname = path; },
    },
    addEventListener: () => {},
    scrollTo: () => {},
  };
  globalThis.fetch = async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify({ runs: runsResponse }) });
});

beforeEach(() => {
  historyCalls.length = 0;
  runsResponse = [];
  Object.assign(state, {
    view: 'project', projectId: 'p1', projects: [{ id: 'p1' }],
    tasks: [{ id: 't1' }], tasksLoading: false, taskId: 't1', task: { id: 't1' }, taskLoading: false,
    runs: [], runsTaskId: 't1', runsLoading: false, selectedRunId: null,
  });
  setPath('/projects/p1/tasks/t1');
});

const finishedRun = (id) => ({ id, taskId: 't1', status: 'done', results: [] });

describe('run URL synchronization', () => {
  test('popstate to a run URL while runs load keeps the run segment and selection', async () => {
    state.runsLoading = true;
    setPath('/projects/p1/tasks/t1/runs/r9');
    await applyLocation();
    expect(state.selectedRunId).toBe('r9');
    expect(historyCalls).toEqual([]); // URL must not be rewritten while loading
    expect(window.location.pathname).toBe('/projects/p1/tasks/t1/runs/r9');
  });

  test('popstate to a known run once loaded selects it without rewriting the URL', async () => {
    state.runs = [finishedRun('r1')];
    setPath('/projects/p1/tasks/t1/runs/r1');
    await applyLocation();
    expect(state.selectedRunId).toBe('r1');
    expect(historyCalls).toEqual([]);
  });

  test('loadRuns corrects the URL after an unknown-run fallback', async () => {
    state.selectedRunId = 'unknown';
    state.runsLoading = true;
    setPath('/projects/p1/tasks/t1/runs/unknown');
    runsResponse = [finishedRun('r1')];
    await loadRuns('t1');
    expect(state.selectedRunId).toBe('r1');
    expect(historyCalls).toEqual([['replace', '/projects/p1/tasks/t1/runs/r1']]);
  });

  test('loadRuns keeps a known requested run and leaves its URL alone', async () => {
    state.selectedRunId = 'r2';
    setPath('/projects/p1/tasks/t1/runs/r2');
    runsResponse = [finishedRun('r1'), finishedRun('r2')];
    await loadRuns('t1');
    expect(state.selectedRunId).toBe('r2');
    expect(historyCalls).toEqual([]); // path already matches
  });

  test('loadRuns reflects the auto-selected newest run on a run-less task URL', async () => {
    state.selectedRunId = null;
    setPath('/projects/p1/tasks/t1');
    runsResponse = [finishedRun('r1')];
    await loadRuns('t1');
    expect(state.selectedRunId).toBe('r1');
    expect(historyCalls).toEqual([['replace', '/projects/p1/tasks/t1/runs/r1']]);
  });
});
