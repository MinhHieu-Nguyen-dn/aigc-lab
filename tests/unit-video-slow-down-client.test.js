/**
 * Browser side of the slow-down flow: the slowed reference is uploaded before the run, and a finished
 * slow result is restored and stored exactly once, with a retry after a failure. Only `fetch` is faked.
 */
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { connectSpeedRestore, pendingRestore, restoreFinishedResults, restoreState, retryRestore } from '../public/modules/restore-speed-controller.js';
import { uploadSlowedReference } from '../public/modules/slowed-reference-upload.js';
import { findTrack, openVideo } from '../public/modules/video-retime-tracks.js';
import { slowDownMp4, videoSeconds } from '../public/modules/video-retime.js';
import { tinyVideo } from './helpers/tiny-video.js';

let fetchSpy;
let errorSpy;
let calls;
/** path -> bytes, JSON value or HTTP status number. */
let answers;

beforeEach(() => {
  calls = [];
  answers = {};
  errorSpy = spyOn(console, 'error').mockImplementation(() => {});
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (path, init = {}) => {
    calls.push({ method: init.method ?? 'GET', path, body: init.body });
    const answer = answers[path.split('?')[0]] ?? 404;
    if (typeof answer === 'number') return Response.json({ error: `status ${answer}` }, { status: answer });
    return answer instanceof Uint8Array ? new Response(answer) : Response.json(answer);
  });
});
afterEach(() => { fetchSpy.mockRestore(); errorSpy.mockRestore(); });

const posts = () => calls.filter((c) => c.method === 'POST');
const bodyBytes = async (call) => new Uint8Array(await call.body.arrayBuffer());

const task = (videoParams, refs = [{ id: 'r1', role: 'ref', media: 'video', filename: 'in.mp4', url: '/files/in.mp4' }]) =>
  ({ id: 't1', kind: 'video', refs, videoParams });

test('an edit with slow-down uploads a slower copy of its reference video', async () => {
  answers = { '/files/in.mp4': tinyVideo(), '/api/tasks/t1/slow-input': {} };
  const steps = [];
  // 10 frames a second slowed is under the 24 models accept, so frames must be added: WebCodecs does
  // that in the browser and is stood in for here.
  const reencoded = [];
  const reencode = async (bytes, factor) => { reencoded.push(factor); return slowDownMp4(bytes, factor); };
  await uploadSlowedReference(task({ taskType: 'edit', slowDown: 1.5 }), (text) => steps.push(text), { reencode });
  expect(reencoded).toEqual([1.5]);
  expect(posts().map((c) => c.path)).toEqual(['/api/tasks/t1/slow-input?refId=r1&factor=1.5']);
  expect(videoSeconds(await bodyBytes(posts()[0]))).toBeCloseTo(1.5, 2);
  expect(steps).toHaveLength(3);
});

test('nothing is uploaded when slow-down is off or the task is not an edit', async () => {
  await uploadSlowedReference(task({ taskType: 'edit', slowDown: 1 }));
  await uploadSlowedReference(task({ taskType: 'extend', slowDown: 2 }));
  await uploadSlowedReference({ id: 't2', kind: 'image', refs: [] });
  expect(calls).toEqual([]);
});

test('a reference that cannot be slowed stops the run with a readable message', async () => {
  const params = { taskType: 'edit', slowDown: 1.5 };
  const webm = { id: 'r1', role: 'ref', media: 'video', filename: 'in.webm', url: '/files/in.webm' };
  const mp4 = { ...webm, filename: 'in.mp4', url: '/files/gone.mp4' };
  await expect(uploadSlowedReference(task(params, [webm]))).rejects.toThrow('MP4 and MOV');
  await expect(uploadSlowedReference(task(params, [mp4, { ...mp4, id: 'r2' }]))).rejects.toThrow('exactly one');
  await expect(uploadSlowedReference(task(params, [mp4]))).rejects.toThrow('no longer stored');
  expect(posts()).toEqual([]);
});

const slowRun = (id) => ({
  id, taskId: 't1', status: 'done',
  inputs: { slow: { refId: 'r1', factor: 1.5, sourceUrl: '/files/source.mp4' } },
  results: [{ modelKey: 'm', status: 'ok', videos: [{ url: '/files/raw.mp4', restore: { factor: 1.5 } }] }],
});
const restoredRun = (id) => {
  const run = slowRun(id);
  run.results[0].videos = [{ url: '/files/final.mp4', slowed: { url: '/files/raw.mp4', factor: 1.5 } }];
  return run;
};

test('a finished slow result is restored to the source length and sound, once', async () => {
  answers = {
    '/files/raw.mp4': slowDownMp4(tinyVideo(), 1.5), '/files/source.mp4': tinyVideo(),
    '/api/runs/once/results/m/final': restoredRun('once'), '/api/runs/once': restoredRun('once'),
  };
  const runs = [];
  let changes = 0;
  connectSpeedRestore({ onRun: (run) => runs.push(run), onChange: () => { changes += 1; } });
  await Promise.all([restoreFinishedResults(slowRun('once')), restoreFinishedResults(slowRun('once'))]);
  expect(posts()).toHaveLength(1);
  const url = new URL(posts()[0].path, 'http://x');
  expect(Number(url.searchParams.get('durationSec'))).toBeCloseTo(1, 2);
  const final = await bodyBytes(posts()[0]);
  expect(videoSeconds(final)).toBeCloseTo(1, 2);
  expect(findTrack(openVideo(final, 'Final').file, 'soun')).toBeTruthy();
  expect(runs).toHaveLength(1);
  expect(pendingRestore(runs[0].results[0])).toBeNull();
  expect(changes).toBeGreaterThan(3);

  // A stale copy of the run is read again instead of being restored a second time.
  await restoreFinishedResults(slowRun('once'));
  expect(posts()).toHaveLength(1);
  expect(runs).toHaveLength(2);
});

test('a failed restore reports its reason, is not repeated by polling, and can be retried', async () => {
  answers = { '/files/raw.mp4': slowDownMp4(tinyVideo(), 1.5), '/files/source.mp4': tinyVideo(), '/api/runs/again/results/m/final': 500 };
  const runs = [];
  connectSpeedRestore({ onRun: (run) => runs.push(run), onChange: () => {} });
  const run = slowRun('again');
  await restoreFinishedResults(run);
  expect(restoreState('again', 'm')).toEqual({ error: 'status 500' });
  await restoreFinishedResults(run);
  expect(posts()).toHaveLength(1);

  answers['/api/runs/again/results/m/final'] = restoredRun('again');
  await retryRestore(run, run.results[0]);
  expect(runs).toHaveLength(1);
  expect(restoreState('again', 'm').error).toBeUndefined();
});

test('an expired slow result asks for a new run', async () => {
  const run = slowRun('expired');
  run.results[0].videos[0].expired = true;
  await restoreFinishedResults(run);
  expect(restoreState('expired', 'm').error).toContain('expired');
  expect(calls).toEqual([]);
});

test('only finished results that carry a restore marker wait for one', () => {
  expect(pendingRestore({ status: 'ok', videos: [{ url: 'a' }] })).toBeNull();
  expect(pendingRestore({ status: 'running' })).toBeNull();
  expect(pendingRestore(restoredRun('x').results[0])).toBeNull();
  expect(pendingRestore(slowRun('x').results[0])).toBeTruthy();
});
