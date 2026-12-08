/**
 * Canvas hardening: recording bodies are size-capped, the gallery caches cards and never parses
 * oversized recordings, downloads are restricted to OSS result hosts (or the saved mock origin),
 * the proxy forwards only the exact call paths the canvas uses, and ffmpeg edits share one slot
 * and one total time budget per request.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness, setupTask, type Harness } from "./helpers/test-harness.ts";
import { allowedSource, MAX_RECORDING_BYTES } from "../src/server/canvas-run-files.ts";
import { isAllowedProxyPath } from "../src/server/canvas-model-studio-proxy.ts";
import { timeBudget } from "../src/server/canvas-media-edit.ts";
import * as ffmpegRunner from "../src/server/canvas-ffmpeg-runner.ts";
import { HttpError } from "../src/server/http-utils.ts";

const RUN = "run-20261207-120000";
const RUNNER_SPEC = "../src/server/canvas-ffmpeg-runner.ts";
const runnerOriginals = { ...ffmpegRunner };
const HAS_FFMPEG = !!Bun.which("ffmpeg") && !!Bun.which("ffprobe");

let h: Harness;
async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(h.app.url + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}
const saveJson = (run: string, name: string, body: unknown) => call("POST", `/canvas/local/save-json?run=${run}&name=${name}`, body);
const registry = async () => (await call("GET", "/canvas/api/runs")).data.runs as Record<string, unknown>[];

beforeAll(async () => {
  h = await createHarness();
  await setupTask(h);
});
afterAll(async () => {
  await h.close();
});

describe("recording size cap", () => {
  test("save-json refuses bodies over the cap, with or without content-length", async () => {
    const big = { blob: "x".repeat(MAX_RECORDING_BYTES) };
    expect((await saveJson(RUN, "run.json", big)).status).toBe(413);

    // Chunked body: no content-length to pre-check, the cap must hit while reading.
    const chunk = new Uint8Array(1024 * 1024).fill(120);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"blob":"'));
        for (let i = 0; i < 6; i++) c.enqueue(chunk);
        c.enqueue(new TextEncoder().encode('"}'));
        c.close();
      },
    });
    const res = await fetch(`${h.app.url}/canvas/local/save-json?run=${RUN}&name=run.json`, {
      method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
  });

  test("a recording under the cap still round-trips", async () => {
    const body = { v: 2, runId: RUN, brief: { product: "Ball" }, blob: "y".repeat(1024 * 1024) };
    expect((await saveJson(RUN, "run.json", body)).status).toBe(200);
    const back = await call("GET", `/canvas/output/${RUN}/run.json`);
    expect(back.data.blob).toBe(body.blob);
  });
});

describe("gallery registry", () => {
  test("cards follow meta.json and run.json changes", async () => {
    const run = "run-20261207-120100";
    expect((await saveJson(run, "run.json", { brief: { product: "Old" }, concept: { data: { title: "Old title" } } })).status).toBe(200);
    expect((await registry()).find((r) => r.runId === run)).toMatchObject({ title: "Old title", product: "Old" });

    // meta.json wins and its updates are picked up (cache invalidation)
    expect((await saveJson(run, "meta.json", { runId: run, title: "Meta v1" })).status).toBe(200);
    expect((await registry()).find((r) => r.runId === run)).toMatchObject({ title: "Meta v1" });
    expect((await saveJson(run, "meta.json", { runId: run, title: "Meta v2 longer" })).status).toBe(200);
    expect((await registry()).find((r) => r.runId === run)).toMatchObject({ title: "Meta v2 longer" });

    // without meta.json the derived card follows run.json edits
    rmSync(join(h.imagesDir, "canvas", run, "meta.json"));
    expect((await saveJson(run, "run.json", { brief: { product: "New" }, concept: { data: { title: "New title" } } })).status).toBe(200);
    expect((await registry()).find((r) => r.runId === run)).toMatchObject({ title: "New title", product: "New" });
  });

  test("an oversized run.json is listed with a bare card instead of being parsed", async () => {
    const run = "run-20261207-120200";
    mkdirSync(join(h.imagesDir, "canvas", run), { recursive: true });
    writeFileSync(join(h.imagesDir, "canvas", run, "run.json"), `{"pad":"${"z".repeat(9 * 1024 * 1024)}"}`);
    const card = (await registry()).find((r) => r.runId === run);
    expect(card).toMatchObject({ runId: run, title: run, complete: false, thumb: null });
  });

  test("deleted runs leave the registry", async () => {
    const run = "run-20261207-120300";
    expect((await saveJson(run, "run.json", { brief: { product: "Gone" } })).status).toBe(200);
    expect((await registry()).some((r) => r.runId === run)).toBe(true);
    rmSync(join(h.imagesDir, "canvas", run), { recursive: true, force: true });
    expect((await registry()).some((r) => r.runId === run)).toBe(false);
  });
});

describe("download source allowlist", () => {
  test("only OSS result hosts and the saved endpoint origin are accepted", () => {
    for (const url of [
      "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/x.png",
      "https://dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com/x.mp4",
      "https://oss-cn-hangzhou.aliyuncs.com/bucket/x.png",
      `${h.mock.url}/images/m/8x8/0.png`,
    ]) expect(allowedSource(h.app.ctx, url).origin).toBe(new URL(url).origin);

    for (const url of [
      "https://ecs.aliyuncs.com/x.png", "https://aliyuncs.com/x.png", "https://ram.aliyuncs.com/x.png",
      "http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/x.png",
      "https://evil.example/x.aliyuncs.com.png", "https://user:pw@x.oss-cn-beijing.aliyuncs.com/a.png",
    ]) expect(() => allowedSource(h.app.ctx, url)).toThrow(HttpError);
  });
});

describe("proxy path allowlist", () => {
  test("only the exact canvas call paths are forwarded", () => {
    for (const path of [
      "/compatible-mode/v1/chat/completions", "/compatible-mode/v1/models",
      "/api/v1/services/aigc/multimodal-generation/generation", "/api/v1/services/aigc/video-generation/video-synthesis",
      "/api/v1/tasks/abc-123", "/api/v1/models", "/api/v1/uploads",
    ]) expect(isAllowedProxyPath(path)).toBe(true);
    for (const path of [
      "/compatible-mode/v1/files", "/compatible-mode/v1/fine_tuning/jobs", "/compatible-mode/v1/chat/completions/x",
      "/api/v1/services/aigc/text-generation/generation", "/api/v1/services/aigc/video-generation/video-synthesis/extra",
      "/api/v1/tasks/a/b", "/compatible-mode/v1//models",
    ]) expect(isAllowedProxyPath(path)).toBe(false);
  });
});

describe("ffmpeg edit budget", () => {
  test("a spent budget stops the next step with 504", async () => {
    const budget = timeBudget(30);
    expect(budget()).toBeGreaterThan(0);
    await Bun.sleep(40);
    try {
      budget();
      throw new Error("budget should have been spent");
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).status).toBe(504);
    }
  });
});

describe.skipIf(!HAS_FFMPEG)("ffmpeg edit slot", () => {
  const MEDIA_RUN = "run-20261207-120400";
  test("a second concurrent split is refused while the first runs", async () => {
    const dir = join(h.imagesDir, "canvas", MEDIA_RUN);
    mkdirSync(dir, { recursive: true });
    const proc = Bun.spawn({
      cmd: ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=180x320:rate=30:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(dir, "take.mp4")],
      stdout: "ignore", stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);

    const segments = [0, 1, 2, 3].map((i) => ({ start: i, duration: 1, name: `seg_${i}.mp4` }));
    const first = call("POST", "/canvas/local/split", { run: MEDIA_RUN, file: "take.mp4", segments });
    const second = await call("POST", "/canvas/local/split", { run: MEDIA_RUN, file: "take.mp4", segments: [{ start: 0, duration: 1, name: "other.mp4" }] });
    expect(second.status).toBe(409);
    expect((await first).status).toBe(200);

    // the slot is free again afterwards
    const third = await call("POST", "/canvas/local/split", { run: MEDIA_RUN, file: "take.mp4", segments: [{ start: 0, duration: 1, name: "after.mp4" }] });
    expect(third.status).toBe(200);
  }, 60_000);
  test("a merge whose encode spends the whole budget still reports the written output", async () => {
    const dir = join(h.imagesDir, "canvas", "run-20261207-120500");
    mkdirSync(dir, { recursive: true });
    const proc = Bun.spawn({
      cmd: ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=180x320:rate=30:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(dir, "take.mp4")],
      stdout: "ignore", stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);

    // Simulate an encode that finishes right at the shared budget limit: once ffmpeg returns,
    // the clock jumps past the budget. The output file is already renamed into place, so the
    // merge must still succeed instead of turning the final probe into a 504.
    const realNow = Date.now;
    let offset = 0;
    Date.now = () => realNow() + offset;
    mock.module(RUNNER_SPEC, () => ({
      ...runnerOriginals,
      runFfmpeg: async (args: string[], timeoutMs?: number) => {
        await runnerOriginals.runFfmpeg(args, timeoutMs);
        offset = 11 * 60_000;
      },
    }));
    try {
      const res = await call("POST", "/canvas/local/merge", { run: "run-20261207-120500", out: "merged.mp4", clips: [{ file: "take.mp4" }] });
      expect(res.status).toBe(200);
      expect(res.data).toMatchObject({ file: "merged.mp4", width: 180, height: 320 });
      expect(res.data.bytes).toBeGreaterThan(0);
    } finally {
      Date.now = realNow;
      mock.module(RUNNER_SPEC, () => runnerOriginals);
    }
  }, 60_000);
});
