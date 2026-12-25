/** Slow-down of video edits: slowed input into the run, pending restore, restored result, share rules. */
import { SELF, env, fetchMock } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ModelResult, RunJson } from "../../src/server/run-store.ts";
import { withRestoredVideo } from "../../src/server/video-slow-down.ts";
import type { WorkerContext } from "../src/context.ts";
import { commitRestoredVideo, findRunResult } from "../src/store/runs.ts";
import { api, login } from "./helpers.ts";

const BASE = "https://example.com";
const MOCK = "https://mock.modelstudio";
const MODEL = "happywan";
const HEAD = [0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0];
/** An MP4 header plus `extra` filler bytes, so each file is recognisable by its size. */
const mp4 = (extra: number) => new Uint8Array([...HEAD, ...new Uint8Array(extra)]);
const keyOf = (url: string) => `assets/${decodeURIComponent(url.slice("/files/".length))}`;

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => fetchMock.assertNoPendingInterceptors());

function send(path: string, cookie: string, bytes: Uint8Array | ReadableStream<Uint8Array>, length?: number): Promise<Response> {
  const declared = length ?? (bytes instanceof Uint8Array ? bytes.byteLength : undefined);
  return SELF.fetch(`${BASE}${path}`, {
    method: "POST", body: bytes as BodyInit,
    headers: { cookie, "content-type": "video/mp4", ...(declared !== undefined ? { "content-length": String(declared) } : {}) },
  });
}

async function status(res: Response | Promise<Response>): Promise<number> {
  const done = await res;
  await done.arrayBuffer();
  return done.status;
}

async function editTask(cookie: string, slowDown: number): Promise<{ tid: string; refId: string; dir: string }> {
  const project = await (await api("POST", "/api/projects", cookie, { name: "Slow" })).json() as { id: string };
  const { id: tid } = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "Edit", kind: "video" })).json() as { id: string };
  expect(await status(api("PATCH", `/api/tasks/${tid}`, cookie, { prompt: "swap the hat", models: [MODEL], videoParams: { taskType: "edit", slowDown } }))).toBe(200);
  const ref = await (await send(`/api/tasks/${tid}/refs?filename=source.mp4`, cookie, mp4(10))).json() as { id: string };
  return { tid, refId: ref.id, dir: `assets/projects/${project.id}/tasks/${tid}/` };
}

/** Runs one slowed edit to success against the mocked upstream; reports the size of the file it received. */
async function finishedSlowRun(cookie: string) {
  const task = await editTask(cookie, 1.5);
  expect(await status(send(`/api/tasks/${task.tid}/slow-input?refId=${task.refId}&factor=1.5`, cookie, mp4(5000)))).toBe(201);
  const started = await api("POST", `/api/tasks/${task.tid}/runs`, cookie, {});
  expect(started.status).toBe(202);
  const { id: rid } = await started.json() as RunJson;

  const sent: { path: string; length: number }[] = [];
  const upstream = fetchMock.get(MOCK);
  upstream.intercept({ method: "GET", path: /^\/api\/v1\/uploads/ }).reply(200, {
    data: { policy: "p", signature: "s", upload_dir: "tmp", upload_host: `${MOCK}/oss`, oss_access_key_id: "k", x_oss_object_acl: "private", x_oss_forbid_overwrite: "true" },
  });
  upstream.intercept({ method: "POST", path: "/oss" }).reply(200, (opts) => {
    const headers = new Headers(opts.headers as Record<string, string>);
    sent.push({ path: opts.path, length: Number(headers.get("content-length")) });
    return "";
  });
  upstream.intercept({ method: "POST", path: "/api/v1/services/aigc/video-generation/video-synthesis" })
    .reply(200, { request_id: "q", output: { task_id: "slow_1", task_status: "PENDING" } });
  upstream.intercept({ method: "GET", path: "/api/v1/tasks/slow_1" })
    .reply(200, { request_id: "q", output: { task_status: "SUCCEEDED", video_url: `${MOCK}/slow.mp4` }, usage: { video_duration: 15 } });
  upstream.intercept({ method: "GET", path: "/slow.mp4" }).reply(200, mp4(50).buffer, { headers: { "content-type": "video/mp4" } });

  const submitted = await (await api("POST", `/api/runs/${rid}/step`, cookie)).json() as RunJson;
  expect(submitted.results[0]!.status, submitted.results[0]!.error ?? "").toBe("running");
  await env.DB.prepare("UPDATE run_results SET last_poll_at = ? WHERE run_id = ?").bind(new Date(Date.now() - 60_000).toISOString(), rid).run();
  const run = await (await api("POST", `/api/runs/${rid}/step`, cookie)).json() as RunJson;
  expect(run.results[0]!.status, run.results[0]!.error ?? "").toBe("ok");
  return { ...task, rid, run, sent, finalPath: `/api/runs/${rid}/results/${MODEL}/final` };
}

async function shareVideos(cookie: string, tid: string, rid: string): Promise<{ media: unknown[]; snapshot: string }> {
  const fields = { prompt: true, model: true, params: true, refs: true, timing: true, cost: true };
  const res = await api("POST", `/api/tasks/${tid}/shares`, cookie, { fields, results: [{ runId: rid, modelKey: MODEL }] });
  expect(res.status).toBe(201);
  const { id } = await res.json() as { id: string };
  const row = await env.DB.prepare("SELECT snapshot FROM task_shares WHERE id = ?").bind(id).first<{ snapshot: string }>();
  const parsed = JSON.parse(row!.snapshot) as { groups: { results: { media: unknown[] }[] }[] };
  return { media: parsed.groups[0]!.results[0]!.media, snapshot: row!.snapshot };
}

describe("slowed input", () => {
  it("is copied into the run and sent to the model instead of the original", async () => {
    const cookie = await login();
    const { run, rid, refId, dir, sent } = await finishedSlowRun(cookie);
    // The upload is the file plus about 1 kB of form fields, so its size tells the slowed copy from the original.
    expect((await env.MEDIA.head(`${dir}runs/${rid}/slowed/${refId}.mp4`))!.size).toBe(mp4(5000).byteLength);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.length).toBeGreaterThan(mp4(5000).byteLength);
    expect(run.inputs.refs[0]!.bytes).toBe(mp4(10).byteLength);
    expect(run.inputs.slow).toMatchObject({ refId, factor: 1.5 });
    expect((await env.MEDIA.head(keyOf(run.inputs.slow!.sourceUrl)))!.size).toBe(mp4(10).byteLength);
    expect(run.results[0]!.videos![0]!.restore).toEqual({ factor: 1.5 });
  });

  it("is required for the exact factor, and a refused start leaves no run behind", async () => {
    const cookie = await login();
    const { tid, refId, dir } = await editTask(cookie, 1.5);
    expect(await status(api("POST", `/api/tasks/${tid}/runs`, cookie, {}))).toBe(400);
    expect(await status(send(`/api/tasks/${tid}/slow-input?refId=${refId}&factor=2`, cookie, mp4(1)))).toBe(201);
    expect(await status(api("POST", `/api/tasks/${tid}/runs`, cookie, {}))).toBe(400);
    expect(await (await api("GET", `/api/tasks/${tid}/runs`, cookie)).json()).toEqual([]);
    expect((await env.MEDIA.list({ prefix: `${dir}runs/` })).objects).toHaveLength(0);
  });

  it("refuses bad uploads", async () => {
    const cookie = await login();
    const { tid, refId, dir } = await editTask(cookie, 1.5);
    const path = `/api/tasks/${tid}/slow-input`;
    expect(await status(send(`${path}?refId=${refId}&factor=3`, cookie, mp4(1)))).toBe(400);
    expect(await status(send(`${path}?refId=other&factor=1.5`, cookie, mp4(1)))).toBe(404);
    expect(await status(send(`${path}?refId=${refId}&factor=1.5`, cookie, new Uint8Array(64)))).toBe(400);
    expect(await status(send(`${path}?refId=${refId}&factor=1.5`, cookie, mp4(1), 101 * 1024 * 1024))).toBe(413);
    expect((await env.MEDIA.list({ prefix: `${dir}slow/` })).objects).toHaveLength(0);
  });

  it("needs a content-length, which R2 requires to stream the upload", async () => {
    const cookie = await login();
    const { tid, refId } = await editTask(cookie, 1.5);
    const unsized = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(mp4(1)); c.close(); } });
    const res = await send(`/api/tasks/${tid}/slow-input?refId=${refId}&factor=1.5`, cookie, unsized);
    expect(res.status).toBe(411);
  });

  it("is announced as a capability", async () => {
    const caps = await (await api("GET", "/api/capabilities", await login())).json() as { slowDownEdit?: boolean };
    expect(caps.slowDownEdit).toBe(true);
  });
});

describe("restored result", () => {
  it("replaces the slow video once, keeps its rating, and only then appears in share links", async () => {
    const cookie = await login();
    const { run, rid, tid, dir, finalPath } = await finishedSlowRun(cookie);
    const raw = run.results[0]!.videos![0]!;
    const rawName = raw.url.split("/").at(-1)!;
    expect(await status(api("PUT", `/api/runs/${rid}/results/${MODEL}/images/0/rating`, cookie, { rating: "like" }))).toBe(200);

    const pending = await shareVideos(cookie, tid, rid);
    expect(pending.media).toEqual([]);
    expect(pending.snapshot).not.toContain(rawName);

    expect(await status(send(finalPath, cookie, mp4(99)))).toBe(400);
    expect(await status(send(`${finalPath}?durationSec=10`, cookie, new Uint8Array(64)))).toBe(400);
    const done = await send(`${finalPath}?durationSec=10`, cookie, mp4(99));
    expect(done.status).toBe(200);
    const video = (await done.json() as RunJson).results[0]!.videos![0]!;
    expect(video).toMatchObject({ durationSec: 10, bytes: mp4(99).byteLength, slowed: { url: raw.url, factor: 1.5 }, rating: "like" });
    expect(video.restore).toBeUndefined();
    expect((await env.MEDIA.head(keyOf(video.url)))!.size).toBe(mp4(99).byteLength);

    const again = await send(`${finalPath}?durationSec=4`, cookie, mp4(5));
    expect(again.status).toBe(200);
    expect((await again.json() as RunJson).results[0]!.videos![0]).toEqual(video);
    const finals = (await env.MEDIA.list({ prefix: `${dir}runs/${rid}/${MODEL}-0-final` })).objects;
    expect(finals).toHaveLength(1);

    const shared = await shareVideos(cookie, tid, rid);
    expect(shared.media).toHaveLength(1);
    expect(shared.snapshot).toContain("-0-final");
    expect(shared.snapshot).not.toContain(rawName);
    expect(shared.snapshot).not.toContain("slowed");
  });

  it("lets only the first of two concurrent restores win", async () => {
    const cookie = await login();
    const { rid } = await finishedSlowRun(cookie);
    const ctx = { db: env.DB } as unknown as WorkerContext;
    const stale = (await findRunResult(ctx, rid, MODEL))!.result;
    const as = (name: string): ModelResult => withRestoredVideo(stale, { url: `/files/projects/${name}.mp4`, bytes: 1, durationSec: 10 });
    expect(await commitRestoredVideo(ctx, rid, as("a"))).toBe(true);
    expect(await commitRestoredVideo(ctx, rid, as("b"))).toBe(false);
    expect((await findRunResult(ctx, rid, MODEL))!.result.videos![0]!.url).toBe("/files/projects/a.mp4");
  });

  it("is refused for unknown results and results without a slow-down", async () => {
    const cookie = await login();
    const { tid } = await editTask(cookie, 1);
    const run = await (await api("POST", `/api/tasks/${tid}/runs`, cookie, {})).json() as RunJson;
    expect(run.inputs.slow).toBeUndefined();
    expect(await status(send(`/api/runs/${run.id}/results/${MODEL}/final?durationSec=5`, cookie, mp4(1)))).toBe(409);
    expect(await status(send(`/api/runs/${run.id}/results/nope/final?durationSec=5`, cookie, mp4(1)))).toBe(404);
  });
});
