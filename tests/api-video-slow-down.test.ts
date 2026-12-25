/**
 * API tests for the slow-down flow of video edits: the slowed reference is uploaded before the run and
 * sent to the model, and the speed-restored video replaces the model's slow output afterwards.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tinyMp4 } from "../scripts/mock-model-studio-video.ts";
import { createHarness, pngBytes, setupTask, type Harness } from "./helpers/test-harness.ts";

const MODEL = "happywan";
let h: Harness;
let pid: string;

beforeAll(async () => {
  h = await createHarness();
  ({ pid } = await setupTask(h));
});
afterAll(() => h.close());

/** A valid-looking MP4 of a recognisable size: `extra` bytes are appended after the header. */
const mp4 = (extra: number) => new Uint8Array([...tinyMp4(), ...new Uint8Array(extra)]);

async function send(path: string, bytes: Uint8Array): Promise<{ status: number; data: any }> {
  const res = await fetch(h.app.url + path, { method: "POST", headers: { "content-type": "video/mp4" }, body: new Uint8Array(bytes) });
  return { status: res.status, data: await res.json() };
}

async function editTask(slowDown: number, filename = "source.mp4", bytes = mp4(10)): Promise<{ tid: string; refId: string }> {
  const task = await h.api("POST", `/api/projects/${pid}/tasks`, { name: "edit", kind: "video" });
  const tid = task.data.id;
  expect((await h.api("PATCH", `/api/tasks/${tid}`, { prompt: "swap the hat", models: [MODEL], videoParams: { taskType: "edit", slowDown } })).status).toBe(200);
  const ref = await h.upload(tid, filename, bytes);
  expect(ref.status).toBe(201);
  return { tid, refId: ref.data.id };
}

const start = (tid: string) => h.api("POST", `/api/tasks/${tid}/runs`, {});

async function finishedSlowRun() {
  const task = await editTask(1.5);
  expect((await send(`/api/tasks/${task.tid}/slow-input?refId=${task.refId}&factor=1.5`, mp4(777))).status).toBe(201);
  const post = await start(task.tid);
  expect(post.status).toBe(202);
  return { ...task, run: await h.waitForRun(post.data.id) };
}

test("slowDown accepts only the offered factors", async () => {
  const { tid } = await editTask(1.75);
  for (const bad of [0, 1.1, 3, "2", null, true]) {
    expect((await h.api("PATCH", `/api/tasks/${tid}`, { videoParams: { slowDown: bad } })).status).toBe(400);
  }
  expect((await h.api("GET", `/api/tasks/${tid}`)).data.videoParams.slowDown).toBe(1.75);
});

test("the slowed copy is sent to the model while the run keeps the original reference", async () => {
  h.mock.video.uploads.length = 0;
  h.mock.video.videoRequests.length = 0;
  const { run, refId } = await finishedSlowRun();
  expect(h.mock.video.uploads.map((u) => u.bytes)).toEqual([mp4(777).byteLength]);
  expect(JSON.stringify(h.mock.video.videoRequests[0]!.parameters)).not.toContain("slow");
  expect(run.inputs.refs[0]).toMatchObject({ id: refId, bytes: mp4(10).byteLength });
  expect(run.inputs.slow).toMatchObject({ refId, factor: 1.5 });
  const video = run.results[0]!.videos![0]!;
  expect(video.restore).toEqual({ factor: 1.5 });
  expect(video.slowed).toBeUndefined();
});

test("the original stays readable for the restore after the reference is deleted from the task", async () => {
  const { run, tid, refId } = await finishedSlowRun();
  expect((await h.api("DELETE", `/api/tasks/${tid}/refs/${refId}`)).status).toBe(200);
  const res = await fetch(h.app.url + run.inputs.slow!.sourceUrl);
  expect(res.status).toBe(200);
  expect((await res.arrayBuffer()).byteLength).toBe(mp4(10).byteLength);
});

test("the restored video replaces the slow one, keeps its rating, and repeating the upload changes nothing", async () => {
  const { run } = await finishedSlowRun();
  const raw = run.results[0]!.videos![0]!;
  expect((await h.api("PUT", `/api/runs/${run.id}/results/${MODEL}/images/0/rating`, { rating: "like" })).status).toBe(200);
  const path = `/api/runs/${run.id}/results/${MODEL}/final`;

  expect((await send(`${path}?durationSec=0`, mp4(99))).status).toBe(400);
  expect((await send(path, mp4(99))).status).toBe(400);
  expect((await send(`${path}?durationSec=10`, new TextEncoder().encode("this is not a video"))).status).toBe(400);
  expect((await send(`${path}?durationSec=10`, new Uint8Array())).status).toBe(400);

  const done = await send(`${path}?durationSec=10.0004`, mp4(99));
  expect(done.status).toBe(200);
  const video = done.data.results[0].videos[0];
  expect(video).toMatchObject({ durationSec: 10, bytes: mp4(99).byteLength, slowed: { url: raw.url, factor: 1.5 }, rating: "like" });
  expect(video.restore).toBeUndefined();
  expect(video.url).not.toBe(raw.url);
  expect((await (await fetch(h.app.url + video.url)).arrayBuffer()).byteLength).toBe(mp4(99).byteLength);
  expect((await (await fetch(h.app.url + raw.url)).arrayBuffer()).byteLength).toBe(raw.bytes);

  const again = await send(`${path}?durationSec=4`, mp4(5));
  expect(again.status).toBe(200);
  expect(again.data.results[0].videos[0]).toEqual(video);
  expect((await (await fetch(h.app.url + video.url)).arrayBuffer()).byteLength).toBe(mp4(99).byteLength);
});

test("a restored video is refused for results that do not wait for one", async () => {
  const { tid } = await editTask(1);
  const run = await h.waitForRun((await start(tid)).data.id);
  expect(run.inputs.slow).toBeUndefined();
  expect(run.results[0]!.videos![0]!.restore).toBeUndefined();
  expect((await send(`/api/runs/${run.id}/results/${MODEL}/final?durationSec=5`, mp4(1))).status).toBe(409);
  expect((await send(`/api/runs/${run.id}/results/nope/final?durationSec=5`, mp4(1))).status).toBe(404);
  expect((await send(`/api/runs/run_missing/results/${MODEL}/final?durationSec=5`, mp4(1))).status).toBe(404);
});

test("a run is refused without a slowed copy for the current reference and factor", async () => {
  const { tid, refId } = await editTask(1.5);
  const missing = await start(tid);
  expect(missing.status).toBe(400);
  expect(missing.data.error).toContain("not uploaded");
  expect((await send(`/api/tasks/${tid}/slow-input?refId=${refId}&factor=2`, mp4(1))).status).toBe(201);
  expect((await start(tid)).status).toBe(400);
  expect((await h.api("GET", `/api/tasks/${tid}/runs`)).data).toEqual([]);
  // The factor only matters for edits: another task type runs without a slowed copy.
  await h.api("PATCH", `/api/tasks/${tid}`, { videoParams: { taskType: "auto" } });
  const run = await start(tid);
  expect(run.status).toBe(202);
  expect((await h.waitForRun(run.data.id)).inputs.slow).toBeUndefined();
});

test("slow-down needs exactly one MP4 or MOV reference video", async () => {
  const { tid } = await editTask(2);
  await h.upload(tid, "look.png", pngBytes());
  expect((await h.api("POST", `/api/tasks/${tid}/compile`, {})).status).toBe(200);
  await h.upload(tid, "second.mp4", mp4(3));
  const two = await h.api("POST", `/api/tasks/${tid}/compile`, {});
  expect(two.status).toBe(400);
  expect(two.data.error).toContain("exactly one reference video");

  const webm = await editTask(2, "clip.webm", new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]));
  const res = await send(`/api/tasks/${webm.tid}/slow-input?refId=${webm.refId}&factor=2`, mp4(1));
  expect(res.status).toBe(400);
  expect(res.data.error).toContain("MP4 and MOV");
  expect((await start(webm.tid)).status).toBe(400);
});

test("bad slowed uploads are refused", async () => {
  const { tid, refId } = await editTask(1.5);
  const path = `/api/tasks/${tid}/slow-input`;
  expect((await send(`${path}?refId=${refId}&factor=3`, mp4(1))).status).toBe(400);
  expect((await send(`${path}?refId=${refId}&factor=1`, mp4(1))).status).toBe(400);
  expect((await send(`${path}?refId=other&factor=1.5`, mp4(1))).status).toBe(404);
  expect((await send(`${path}?refId=${refId}&factor=1.5`, new TextEncoder().encode("plain text, no video"))).status).toBe(400);
  expect((await send(`/api/tasks/nope/slow-input?refId=${refId}&factor=1.5`, mp4(1))).status).toBe(404);
});

test("uploading a new slowed copy does not change the one an earlier run was started with", async () => {
  const { run, tid, refId } = await finishedSlowRun();
  expect((await send(`/api/tasks/${tid}/slow-input?refId=${refId}&factor=1.5`, mp4(5))).status).toBe(201);
  const frozen = join(h.imagesDir, "projects", pid, "tasks", tid, "runs", run.id, "slowed", `${refId}.mp4`);
  expect(readFileSync(frozen).byteLength).toBe(mp4(777).byteLength);
});
