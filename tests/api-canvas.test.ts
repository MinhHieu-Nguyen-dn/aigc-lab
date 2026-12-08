/**
 * Ad canvas (/canvas): the Model Studio proxy uses the saved credentials and an allowlist and never
 * returns the key; run files round-trip through save/save-json and the disk-built run registry;
 * names that could escape the run folder are refused; the static pages are served. ffmpeg cases run
 * only when ffmpeg/ffprobe are on PATH.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness, MOCK_GOOD_KEY, setupTask, type Harness } from "./helpers/test-harness.ts";
import { secretScrubber } from "../src/server/canvas-model-studio-proxy.ts";

const RUN = "run-20261207-101500";
const HAS_FFMPEG = !!Bun.which("ffmpeg") && !!Bun.which("ffprobe");

let h: Harness;
const texts: string[] = [];
async function call(method: string, path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers };
  const res = await fetch(h.app.url + path, { method, headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  const text = await res.text();
  texts.push(text);
  res.headers.forEach((value, name) => texts.push(`${name}: ${value}`));
  return { status: res.status, text, headers: res.headers, data: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

beforeAll(async () => {
  h = await createHarness();
  mkdirSync(join(h.publicDir, "canvas"), { recursive: true });
  writeFileSync(join(h.publicDir, "canvas", "index.html"), "<!doctype html><title>canvas live</title>");
  writeFileSync(join(h.publicDir, "canvas", "presenter.html"), "<!doctype html><title>canvas presenter</title>");
  writeFileSync(join(h.publicDir, "canvas", "demos.html"), "<!doctype html><title>canvas demos</title>");
  writeFileSync(join(h.publicDir, "canvas", "app.js"), "'use strict';");
});
afterAll(async () => {
  // Nothing the browser received may carry the saved key (status, proxy, errors, headers).
  for (const t of [...texts, ...h.responses]) expect(t).not.toContain(MOCK_GOOD_KEY);
  await h.close();
});

describe("canvas status and proxy", () => {
  test("status reports missing credentials, proxy refuses without them", async () => {
    const status = await call("GET", "/canvas/local/status");
    expect(status.status).toBe(200);
    expect(status.data).toMatchObject({ ok: true, creds: false, host: "", outDir: "canvas" });
    const res = await call("GET", "/canvas/proxy/api/v1/tasks/abc");
    expect(res.status).toBe(412);
  });

  test("proxy calls Model Studio with the saved key, ignoring a browser Authorization header", async () => {
    await setupTask(h);
    const status = await call("GET", "/canvas/local/status");
    expect(status.data).toMatchObject({ ok: true, creds: true, host: h.mock.url });
    expect(status.text).not.toContain("apiKey");

    const res = await call("GET", "/canvas/proxy/api/v1/tasks/abc", { headers: { authorization: "Bearer evil" } });
    expect(res.status).toBe(200);
    expect(res.data.output.task_status).toBe("UNKNOWN");
  });

  test("async video submit and poll pass the DashScope headers through", async () => {
    const submit = await call("POST", "/canvas/proxy/api/v1/services/aigc/video-generation/video-synthesis", {
      body: { model: "wan-canvas", input: { prompt: "a ball" } }, headers: { "x-dashscope-async": "enable" },
    });
    expect(submit.status).toBe(200);
    const id = submit.data.output.task_id as string;
    let out: { task_status: string; video_url?: string } = { task_status: "PENDING" };
    for (let i = 0; i < 5 && out.task_status !== "SUCCEEDED"; i++) out = (await call("GET", `/canvas/proxy/api/v1/tasks/${id}`)).data.output;
    expect(out.task_status).toBe("SUCCEEDED");
    expect(h.mock.video.videoRequests.at(-1)?.async).toBe(true);

    // the result URL is on the saved endpoint's origin, so the canvas may save it into the run
    const saved = await call("POST", "/canvas/local/save", { body: { url: out.video_url, run: RUN, name: "take.mp4" } });
    expect(saved.status).toBe(200);
    expect(saved.data).toMatchObject({ path: `/output/${RUN}/take.mp4`, file: "take.mp4" });
    const file = await fetch(`${h.app.url}/canvas/output/${RUN}/take.mp4`, { headers: { range: "bytes=0-3" } });
    expect(file.status).toBe(206);
    expect((await file.arrayBuffer()).byteLength).toBe(4);
  });

  test("disallowed paths and methods are refused before any upstream call", async () => {
    for (const path of [
      "/__mock/requests", "/api/v1/apps/x/completion", "/api/v1/tasks/a/b", "/compatible-mode/v1//models", "/api/v1/tasks/..%2Fx",
      "/compatible-mode/v1/files", "/api/v1/services/aigc/text-generation/generation", "/api/v1/services/aigc/x",
    ]) {
      const res = await call("GET", `/canvas/proxy${path}`);
      expect(res.status).toBe(403);
    }
    expect((await call("DELETE", "/canvas/proxy/api/v1/tasks/abc")).status).toBe(405);
    expect((await call("POST", "/canvas/proxy/compatible-mode/v1/chat/completions", { headers: { "content-type": "text/plain" } })).status).toBe(415);
  });

  test("save only downloads from Alibaba Cloud or the saved endpoint", async () => {
    for (const url of ["http://example.com/a.png", "https://evil.example/x.aliyuncs.com.png", "file:///etc/passwd", "https://user:pw@x.aliyuncs.com/a.png"]) {
      const res = await call("POST", "/canvas/local/save", { body: { url, run: RUN, name: "asset_A.png" } });
      expect(res.status).toBe(400);
    }
  });

  test("temporary storage upload uses the saved key and returns an oss:// URL", async () => {
    const res = await call("POST", "/canvas/local/upload", { body: { run: RUN, file: "take.mp4", model: "wan2.7-videoedit" } });
    expect(res.status).toBe(200);
    expect(res.data.url).toMatch(/^oss:\/\/dashscope-instant\/mock\/.+\/take\.mp4$/);
    expect(h.mock.video.uploads.at(-1)?.model).toBe("wan2.7-videoedit");
  });
});

describe("secret scrubber", () => {
  test("masks the key across chunk boundaries and passes other bytes through", async () => {
    const key = "sk-abcdef123456";
    const parts = ['{"echo":"sk-abc', 'def123456","n":"sk-x"}', ' tail s', "k-"];
    const stream = new ReadableStream<Uint8Array>({
      start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); },
    }).pipeThrough(secretScrubber(key));
    expect(await new Response(stream).text()).toBe('{"echo":"***","n":"sk-x"} tail sk-');
  });
});

describe("canvas run files", () => {
  test("save-json round-trips and the registry is built from disk", async () => {
    const state = { v: 2, runId: RUN, brief: { product: "Ball" }, concept: { data: { title: "One Ball" } }, final: { status: "done" } };
    const saved = await call("POST", `/canvas/local/save-json?run=${RUN}&name=run.json`, { body: state });
    expect(saved.status).toBe(200);
    const back = await call("GET", `/canvas/output/${RUN}/run.json`);
    expect(back.data).toEqual(state);

    // derived card while meta.json is missing
    let runs = (await call("GET", "/canvas/api/runs")).data.runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ runId: RUN, title: "One Ball", product: "Ball", complete: true, thumb: null });

    const meta = { runId: RUN, title: "Meta title", product: "Ball", savedAt: 1_800_000_000_000, complete: true, totalMs: 1000, cost: 1.5, video: "wan", mode: "single", lang: "en", thumb: "javascript:alert(1)" };
    expect((await call("POST", `/canvas/local/save-json?run=${RUN}&name=meta.json`, { body: meta })).status).toBe(200);
    runs = (await call("GET", "/canvas/api/runs")).data.runs;
    expect(runs[0]).toMatchObject({ runId: RUN, title: "Meta title", cost: 1.5, savedAt: 1_800_000_000_000, thumb: null });

    // a folder without run.json is not listed
    mkdirSync(join(h.imagesDir, "canvas", "run-20260101-000000"), { recursive: true });
    expect((await call("GET", "/canvas/api/runs")).data.runs).toHaveLength(1);
  });

  test("save-json rejects other names, bad run ids and non-JSON bodies", async () => {
    expect((await call("POST", `/canvas/local/save-json?run=${RUN}&name=evil.json`, { body: {} })).status).toBe(400);
    expect((await call("POST", "/canvas/local/save-json?run=../x&name=run.json", { body: {} })).status).toBe(400);
    expect((await call("POST", `/canvas/local/save-json?run=${RUN}&name=meta.json`, { body: { runId: "run-20990101-000000" } })).status).toBe(400);
    expect((await call("POST", `/canvas/local/save-json?run=${RUN}&name=run.json`, { headers: { "content-type": "text/plain" }, body: "x" })).status).toBe(415);
  });

  test("path traversal is rejected everywhere", async () => {
    for (const path of [
      `/canvas/output/${RUN}/..%2F..%2Fcredentials.json`, "/canvas/output/..%2F..%2Fimages/credentials.json",
      `/canvas/output/${RUN}/.hidden.json`, `/canvas/output/${RUN}/run.json%00.png`, "/canvas/output/run-1/run.json",
      "/canvas/..%2F..%2Fpackage.json", "/canvas/assets/..%2F..%2F..%2Fpackage.json",
    ]) {
      const res = await call("GET", path);
      expect(res.status).toBe(404);
    }
    for (const name of ["../x.png", "a/b.png", ".png", "x.sh", "x.png/"]) {
      const res = await call("POST", "/canvas/local/save", { body: { url: `${h.mock.url}/images/m/8x8/0.png`, run: RUN, name } });
      expect(res.status).toBe(400);
    }
    const split = await call("POST", "/canvas/local/split", { body: { run: RUN, file: "../take.mp4", segments: [{ start: 0, duration: 1, name: "s.mp4" }] } });
    expect(split.status).toBe(400);
    expect(existsSync(join(h.imagesDir, "canvas", "x.png"))).toBe(false);
  });
});

describe("canvas static pages", () => {
  test("live page, presenter and demos are served; misses are real 404s", async () => {
    const redirect = await fetch(`${h.app.url}/canvas`, { redirect: "manual" });
    expect(redirect.status).toBe(308);
    expect(redirect.headers.get("location")).toBe("/canvas/");
    for (const [path, title] of [["/canvas/", "canvas live"], ["/canvas/presenter", "canvas presenter"], ["/canvas/demos", "canvas demos"]] as const) {
      const res = await call("GET", path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain("text/html");
      expect(res.text).toContain(title);
    }
    expect((await call("GET", "/canvas/app.js")).status).toBe(200);
    expect((await call("GET", "/canvas/missing.js")).status).toBe(404);
    expect((await call("GET", "/canvas/some/deep/link")).status).toBe(404);
    expect((await call("POST", "/canvas/index.html", { body: {} })).status).toBe(405);
  });
});

describe.skipIf(!HAS_FFMPEG)("canvas ffmpeg", () => {
  const MEDIA_RUN = "run-20261207-101600";
  async function makeClip(name: string, seconds: number, audio: boolean) {
    const dir = join(h.imagesDir, "canvas", MEDIA_RUN);
    mkdirSync(dir, { recursive: true });
    const args = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=180x320:rate=30:duration=${seconds}`];
    if (audio) args.push("-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`);
    args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", ...(audio ? ["-c:a", "aac", "-shortest"] : []), join(dir, name));
    const proc = Bun.spawn({ cmd: args, stdout: "ignore", stderr: "pipe" });
    expect(await proc.exited).toBe(0);
  }

  test("status reports the ffmpeg version", async () => {
    expect((await call("GET", "/canvas/local/status")).data.ffmpeg).toContain("ffmpeg");
  });

  test("split cuts segments and merge joins them with a fade and a cut", async () => {
    await makeClip("take.mp4", 4, true);
    await makeClip("shot2.mp4", 2, false);
    const split = await call("POST", "/canvas/local/split", {
      body: { run: MEDIA_RUN, file: "take.mp4", segments: [{ start: 0, duration: 2, name: "seg_a.mp4" }, { start: 2, duration: 2, name: "seg_b.mp4" }] },
    });
    expect(split.status).toBe(200);
    expect(split.data.files.map((f: { name: string }) => f.name)).toEqual(["seg_a.mp4", "seg_b.mp4"]);

    const merge = await call("POST", "/canvas/local/merge", {
      body: {
        run: MEDIA_RUN, out: `wonderclip_ad_${MEDIA_RUN}.mp4`,
        clips: [{ file: "seg_a.mp4" }, { file: "seg_b.mp4", audioFile: "seg_a.mp4" }, { file: "shot2.mp4" }],
        joins: ["fade", "cut"], transition: "dissolve", fade: 0.5,
      },
    });
    expect(merge.status).toBe(200);
    expect(merge.data).toMatchObject({ file: `wonderclip_ad_${MEDIA_RUN}.mp4`, width: 180, height: 320 });
    expect(merge.data.duration).toBeGreaterThan(5.2);
    expect(merge.data.duration).toBeLessThan(5.8);
    expect(merge.data.bytes).toBeGreaterThan(0);
  }, 60_000);

  test("merge refuses unknown clips and bad fades", async () => {
    expect((await call("POST", "/canvas/local/merge", { body: { run: MEDIA_RUN, out: "o.mp4", clips: [{ file: "nope.mp4" }] } })).status).toBe(404);
    expect((await call("POST", "/canvas/local/merge", { body: { run: MEDIA_RUN, out: "o.mp4", clips: [{ file: "take.mp4" }], fade: 99 } })).status).toBe(400);
  });
});
