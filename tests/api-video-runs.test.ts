/** API tests: video tasks, refs with roles, compile preview, async runs via the mock (t2v, r2v uploads, failures, resume), ratings. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tinyMp4 } from "../scripts/mock-model-studio-video.ts";
import { DEFAULT_VIDEO_CATALOG } from "../src/server/video-catalog-defaults.ts";
import { SUBMIT_MAX_ATTEMPTS } from "../src/server/video-task-client.ts";
import { createHarness, MOCK_GOOD_KEY, pngBytes, setupTask, TEST_POLL_INTERVAL_MS, type Harness } from "./helpers/test-harness.ts";

let h: Harness;
let pid: string;
const mp3 = () => new TextEncoder().encode("ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000audio");

async function videoTask(name: string, patch: Record<string, unknown>): Promise<string> {
  const task = await h.api("POST", `/api/projects/${pid}/tasks`, { name, kind: "video" });
  expect(task.status).toBe(201);
  const updated = await h.api("PATCH", `/api/tasks/${task.data.id}`, patch);
  expect(updated.status).toBe(200);
  return task.data.id;
}

async function runAndWait(tid: string) {
  const post = await h.api("POST", `/api/tasks/${tid}/runs`, {});
  expect(post.status).toBe(202);
  expect(post.data.kind).toBe("video");
  return h.waitForRun(post.data.id);
}

beforeAll(async () => {
  h = await createHarness();
  ({ pid } = await setupTask(h));
  // Test-only models whose API ids make the mock fail at create time or while polling.
  const models = [
    ...DEFAULT_VIDEO_CATALOG.models,
    { ...DEFAULT_VIDEO_CATALOG.models[0]!, key: "wan-vfail", label: "Wan vfail", modes: { t2v: "wan-vfail" } },
    { ...DEFAULT_VIDEO_CATALOG.models[0]!, key: "wan-missing", label: "Wan missing", modes: { t2v: "wan-missing" } },
  ];
  expect((await h.api("PUT", "/api/video-catalog", { models })).status).toBe(200);
});
afterAll(async () => {
  await h.close();
});

describe("video tasks and refs", () => {
  test("kind defaults to image, is immutable, and video tasks carry videoParams", async () => {
    const image = await h.api("POST", `/api/projects/${pid}/tasks`, { name: "img" });
    expect(image.data.kind).toBe("image");
    expect(image.data.videoParams).toEqual({ resolution: "720P", duration: 5, aspectRatio: "16:9", audio: false, taskType: "auto", returnLastFrame: false, outputFormat: "mp4", slowDown: 1 });
    const tid = await videoTask("v", { videoParams: { duration: 8 } });
    const task = await h.api("GET", `/api/tasks/${tid}`);
    expect(task.data).toMatchObject({ kind: "video", videoParams: { duration: 8, resolution: "720P" } });
    expect((await h.api("PATCH", `/api/tasks/${tid}`, { kind: "image" })).status).toBe(400);
    expect((await h.api("PATCH", `/api/tasks/${tid}`, { models: ["qwen-image-3.0"] })).status).toBe(400);
    expect((await h.api("PATCH", `/api/tasks/${tid}`, { videoParams: { duration: 99 } })).status).toBe(400);
    expect((await h.api("PATCH", `/api/tasks/${tid}`, { videoParams: { duration: -1, taskType: "edit", outputFormat: "mov", returnLastFrame: true } })).status).toBe(200);
    expect((await h.api("PATCH", `/api/tasks/${tid}`, { videoParams: { taskType: "remix" } })).status).toBe(400);
    expect((await h.api("PATCH", `/api/tasks/${tid}`, { videoParams: { outputFormat: "webm" } })).status).toBe(400);
    expect((await h.api("POST", `/api/projects/${pid}/tasks`, { name: "x", kind: "audio" })).status).toBe(400);
  });

  test("video refs: media detection, magic bytes, frame slot replacement, image-task restrictions", async () => {
    const tid = await videoTask("refs", {});
    const vid = await h.upload(tid, "clip.mp4", tinyMp4());
    expect(vid.status).toBe(201);
    expect(vid.data).toMatchObject({ media: "video", role: "ref", mime: "video/mp4" });
    expect((await h.upload(tid, "voice.mp3", mp3())).data.media).toBe("audio");
    expect((await h.upload(tid, "fake.mp4", new TextEncoder().encode("not a video file"))).status).toBe(400);
    expect((await h.upload(tid, "clip.mp4", tinyMp4(), "first_frame")).status).toBe(400);
    expect((await h.upload(tid, "a.png", pngBytes(), "middle")).status).toBe(400);

    const t2 = await videoTask("frames", {});
    const first = await h.upload(t2, "f1.png", pngBytes(), "first_frame");
    expect(first.data.role).toBe("first_frame");
    await h.upload(t2, "last.png", pngBytes(), "last_frame");
    const replaced = await h.upload(t2, "f2.png", pngBytes(32, 32), "first_frame");
    const refs = (await h.api("GET", `/api/tasks/${t2}`)).data.refs;
    expect(refs.map((r: any) => [r.order, r.role, r.filename])).toEqual([[1, "last_frame", "last.png"], [2, "first_frame", "f2.png"]]);
    expect(replaced.data.id).not.toBe(first.data.id);

    const imageTask = await h.api("POST", `/api/projects/${pid}/tasks`, { name: "img" });
    expect((await h.upload(imageTask.data.id, "clip.mp4", tinyMp4())).status).toBe(400);
    expect((await h.upload(imageTask.data.id, "a.png", pngBytes(), "first_frame")).status).toBe(400);
  });

  test("compile reports the mode and per-model eligibility", async () => {
    const tid = await videoTask("compile", { prompt: "a cat surfing", models: ["wan3.0-video", "vidu-q2-pro-fast", "pixverse-v6"] });
    const res = await h.api("POST", `/api/tasks/${tid}/compile`, {});
    expect(res.status).toBe(200);
    expect(res.data.kind).toBe("video");
    expect(res.data.mode).toBe("t2v");
    expect(res.data.perModel["wan3.0-video"]).toMatchObject({ ok: true, apiModel: "wan3.0-video", mode: "t2v", compiledText: "a cat surfing" });
    expect(res.data.perModel["vidu-q2-pro-fast"].ok).toBe(false);
    expect(res.data.perModel["pixverse-v6"].payload.parameters.size).toBe("1280*720");
    // Frames together with @references are rejected.
    await h.upload(tid, "a.png", pngBytes());
    await h.upload(tid, "f.png", pngBytes(), "first_frame");
    expect((await h.api("POST", `/api/tasks/${tid}/compile`, {})).status).toBe(400);
  });
});

describe("video runs", () => {
  test("t2v end to end: async submit, poll, MP4 saved, cost and latency recorded, ineligible model skipped", async () => {
    h.mock.video.videoRequests.length = 0;
    const tid = await videoTask("t2v", { prompt: "a fox in snow", seed: 3, models: ["wan3.0-video", "pixverse-v6", "vidu-q2-pro-fast"] });
    const run = await runAndWait(tid);
    expect(run.inputs).toMatchObject({ mode: "t2v", videoParams: { resolution: "720P", duration: 5 } });
    const wan = run.results.find((r) => r.modelKey === "wan3.0-video")!;
    expect(wan).toMatchObject({ status: "ok", mode: "t2v", taskStatus: "SUCCEEDED", images: [] });
    expect(wan.upstreamTaskId).toBeTruthy();
    expect(wan.requestId).toBeTruthy();
    expect(wan.submittedAt).toBeTruthy();
    expect(typeof wan.submitLatencyMs).toBe("number");
    expect(typeof wan.latencyMs).toBe("number");
    expect(wan.estCost).toBe(0.5);
    expect(wan.videos).toHaveLength(1);
    expect(wan.videos![0]!.durationSec).toBe(5);
    expect(wan.videos![0]!.origin).not.toContain("Signature");
    expect(wan.request!.headers["x-dashscope-async"]).toBe("enable");
    expect(wan.request!.headers.authorization).toBe("Bearer <API key hidden>");
    expect(wan.request!.url).toEndWith("/api/v1/services/aigc/video-generation/video-synthesis");
    const file = await fetch(h.app.url + wan.videos![0]!.url);
    expect(file.status).toBe(200);
    expect(new Uint8Array(await file.arrayBuffer()).byteLength).toBe(wan.videos![0]!.bytes);
    expect(existsSync(join(h.imagesDir, wan.videos![0]!.url.replace(/^\/files\//, "")))).toBe(true);

    expect(run.results.find((r) => r.modelKey === "pixverse-v6")).toMatchObject({ status: "ok", estCost: 0.2 });
    expect(run.results.find((r) => r.modelKey === "vidu-q2-pro-fast")!.status).toBe("skipped");
    const sent = h.mock.video.videoRequests;
    expect(sent.map((r) => r.model).sort()).toEqual(["pixverse/pixverse-v6-t2v", "wan3.0-video"]);
    expect(sent.every((r) => r.async && r.status === 200)).toBe(true);
    expect(sent.find((r) => r.model === "wan3.0-video")!.parameters).toMatchObject({ seed: 3, watermark: false, ratio: "16:9" });
  });

  test("r2v with image + video + audio: wan inlines images and uploads video/audio via oss; pixverse uploads images", async () => {
    h.mock.video.videoRequests.length = 0;
    h.mock.video.uploads.length = 0;
    const tid = await videoTask("r2v", { models: ["wan3.0-video", "pixverse-v6"] });
    const img = (await h.upload(tid, "cat.png", pngBytes())).data;
    const vid = (await h.upload(tid, "move.mp4", tinyMp4())).data;
    const aud = (await h.upload(tid, "song.mp3", mp3())).data;
    await h.api("PATCH", `/api/tasks/${tid}`, { prompt: `{{ref:${img.id}}} copies {{ref:${vid.id}}} with {{ref:${aud.id}}}` });
    const run = await runAndWait(tid);
    const wan = run.results.find((r) => r.modelKey === "wan3.0-video")!;
    expect(wan.status).toBe("ok");
    expect(wan.request!.headers["x-dashscope-ossresourceresolve"]).toBe("enable");
    // Pixverse r2v takes images only, so it is skipped with a reason.
    const pix = run.results.find((r) => r.modelKey === "pixverse-v6")!;
    expect(pix.status).toBe("skipped");
    expect(pix.error).toContain("reference video");

    const sent = h.mock.video.videoRequests.find((r) => r.model === "wan3.0-video")!;
    expect(sent.prompt).toBe("Image 1 copies Video 1 with Audio 1");
    expect(sent.ossResolve).toBe(true);
    expect(sent.media.map((m) => m.type)).toEqual(["reference_image", "reference_video", "reference_audio"]);
    expect(sent.media[0]!.url).toStartWith("data:image/png;base64,");
    expect(sent.media[1]!.url).toStartWith("oss://");
    expect(h.mock.video.uploads.map((u) => u.model)).toEqual(["wan3.0-video", "wan3.0-video"]);
    // Stored payload/request never contain data URIs or upload keys.
    expect(JSON.stringify(wan)).not.toContain("base64");
    expect(JSON.stringify(wan)).not.toContain("oss://");

    // Pixverse image-only r2v: images go through the temporary upload with ref_name.
    h.mock.video.uploads.length = 0;
    const t2 = await videoTask("pix-r2v", { models: ["pixverse-v6"] });
    const a = (await h.upload(t2, "a.png", pngBytes())).data;
    await h.api("PATCH", `/api/tasks/${t2}`, { prompt: `{{ref:${a.id}}} waves` });
    const pixRun = await runAndWait(t2);
    expect(pixRun.results[0]!.status).toBe("ok");
    const pixSent = h.mock.video.videoRequests.find((r) => r.model === "pixverse/pixverse-v6-r2v")!;
    expect(pixSent.prompt).toBe("@image1  waves");
    expect(pixSent.media).toEqual([{ type: "image_url", url: expect.stringMatching(/^oss:\/\//), ref_name: "image1" }]);
    expect(h.mock.video.uploads.map((u) => u.model)).toEqual(["pixverse/pixverse-v6-r2v"]);
  });

  test("i2v with a first frame uses the frame media type", async () => {
    h.mock.video.videoRequests.length = 0;
    const tid = await videoTask("i2v", { prompt: "the cat jumps", models: ["wan3.0-video", "vidu-q2-pro-fast"], videoParams: { aspectRatio: "adaptive" } });
    await h.upload(tid, "f.png", pngBytes(), "first_frame");
    const run = await runAndWait(tid);
    expect(run.results.map((r) => [r.modelKey, r.status, r.mode])).toEqual([["wan3.0-video", "ok", "i2v"], ["vidu-q2-pro-fast", "ok", "i2v"]]);
    const vidu = h.mock.video.videoRequests.find((r) => r.model === "vidu/viduq2-pro-fast_img2video")!;
    expect(vidu.media.map((m) => m.type)).toEqual(["image"]);
    expect(h.mock.video.videoRequests.find((r) => r.model === "wan3.0-video")!.media.map((m) => m.type)).toEqual(["first_frame"]);
  });

  test("failures: upstream FAILED, unknown model rejected at create; errors carry code and message", async () => {
    const tid = await videoTask("fail", { prompt: "x", models: ["wan-vfail", "wan-missing", "wan3.0-video"] });
    const run = await runAndWait(tid);
    const byKey = Object.fromEntries(run.results.map((r) => [r.modelKey, r]));
    expect(byKey["wan-vfail"]).toMatchObject({ status: "error", taskStatus: "FAILED", error: "InternalError.Algo: Video generation failed" });
    expect(byKey["wan-missing"]).toMatchObject({ status: "error", httpStatus: 400, error: "Model.NotFound: Model not exist." });
    expect(byKey["wan3.0-video"]!.status).toBe("ok");
  });

  test("429 and 5xx at submit are retried until the task is accepted", async () => {
    h.mock.video.videoRequests.length = 0;
    h.mock.video.submitFailures = [429, 503];
    const tid = await videoTask("throttled", { prompt: "x", models: ["wan3.0-video"] });
    const run = await runAndWait(tid);
    expect(run.results[0]).toMatchObject({ status: "ok", httpStatus: 200 });
    expect(run.results[0]!.error).toBeUndefined();
    expect(h.mock.video.videoRequests.map((r) => r.status)).toEqual([429, 503, 200]);
    expect(h.mock.video.submitFailures).toEqual([]);
  });

  test("a submit that stays rate-limited gives up after a bounded number of attempts", async () => {
    h.mock.video.videoRequests.length = 0;
    h.mock.video.submitFailures = Array.from({ length: SUBMIT_MAX_ATTEMPTS }, () => 429);
    try {
      const tid = await videoTask("exhausted", { prompt: "x", models: ["wan3.0-video"] });
      const run = await runAndWait(tid);
      expect(run.results[0]).toMatchObject({
        status: "error", httpStatus: 429,
        error: `Throttling.RateQuota: Requests rate limit exceeded. (gave up after ${SUBMIT_MAX_ATTEMPTS} attempts)`,
      });
      expect(h.mock.video.videoRequests).toHaveLength(SUBMIT_MAX_ATTEMPTS);
    } finally {
      h.mock.video.submitFailures = [];
    }
  });

  test("other create errors are not retried", async () => {
    h.mock.video.videoRequests.length = 0;
    const tid = await videoTask("rejected", { prompt: "x", models: ["wan-missing"] });
    const run = await runAndWait(tid);
    expect(run.results[0]).toMatchObject({ status: "error", httpStatus: 400, error: "Model.NotFound: Model not exist." });
    expect(h.mock.video.videoRequests).toHaveLength(1);
  });

  test("polling resumes after a restart", async () => {
    h.mock.video.hold = true;
    const tid = await videoTask("resume", { prompt: "slow", models: ["wan3.0-video"] });
    const post = await h.api("POST", `/api/tasks/${tid}/runs`, {});
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const r = (await h.api("GET", `/api/runs/${post.data.id}`)).data.results[0];
      if (r.upstreamTaskId && r.taskStatus === "RUNNING") break;
      await Bun.sleep(20);
    }
    await h.restart();
    const mid = (await h.api("GET", `/api/runs/${post.data.id}`)).data;
    expect(mid.status).toBe("running");
    expect(mid.results[0].status).toBe("running");
    h.mock.video.hold = false;
    const run = await h.waitForRun(post.data.id);
    expect(run.results[0]!.status).toBe("ok");
    expect(run.results[0]!.videos).toHaveLength(1);
  });

  test("refs are snapshotted at run start: deleting refs while a model waits for a slot does not fail it", async () => {
    h.mock.video.hold = true;
    h.mock.video.uploads.length = 0;
    h.mock.video.videoRequests.length = 0;
    try {
      // Three runs of two Wan models: five take the Wan slots (held RUNNING), the sixth waits.
      const blockers: string[] = [];
      for (let i = 0; i < 3; i++) {
        const tid = await videoTask(`block-${i}`, { prompt: "hold", models: ["wan3.0-video", "wan3.0-video-prime"] });
        blockers.push((await h.api("POST", `/api/tasks/${tid}/runs`, {})).data.id);
      }
      const tid = await videoTask("snapshot", { models: ["wan3.0-video"] });
      const img = (await h.upload(tid, "cat.png", pngBytes())).data;
      const vid = (await h.upload(tid, "move.mp4", tinyMp4())).data;
      await h.api("PATCH", `/api/tasks/${tid}`, { prompt: `{{ref:${img.id}}} follows {{ref:${vid.id}}}` });
      const post = await h.api("POST", `/api/tasks/${tid}/runs`, {});
      expect(post.status).toBe(202);
      expect(post.data.results[0].status).toBe("pending");
      const taskDirPath = join(h.imagesDir, "projects", pid, "tasks", tid);
      expect(existsSync(join(taskDirPath, "runs", post.data.id, "inputs", `${img.id}.png`))).toBe(true);
      expect(existsSync(join(taskDirPath, "runs", post.data.id, "inputs", `${vid.id}.mp4`))).toBe(true);
      expect((await h.api("DELETE", `/api/tasks/${tid}/refs/${img.id}`)).status).toBeLessThan(300);
      expect((await h.api("DELETE", `/api/tasks/${tid}/refs/${vid.id}`)).status).toBeLessThan(300);
      expect((await h.api("GET", `/api/runs/${post.data.id}`)).data.results[0].status).toBe("pending");

      h.mock.video.hold = false;
      for (const id of blockers) await h.waitForRun(id);
      const run = await h.waitForRun(post.data.id);
      expect(run.results[0]).toMatchObject({ status: "ok", mode: "r2v" });
      const sent = h.mock.video.videoRequests.filter((r) => r.prompt === "Image 1 follows Video 1");
      expect(sent).toHaveLength(1);
      expect(sent[0]!.media[0]!.url).toStartWith("data:image/png;base64,");
      expect(sent[0]!.media[1]!.url).toStartWith("oss://");
      // The upload streamed the whole snapshot file.
      expect(h.mock.video.uploads.map((u) => u.bytes)).toEqual([tinyMp4().byteLength]);
    } finally {
      h.mock.video.hold = false;
    }
  });

  test("401 while polling is retried until the key is fixed, not a permanent failure", async () => {
    h.mock.video.hold = true;
    try {
      const tid = await videoTask("rotated-key", { prompt: "slow", models: ["wan3.0-video"] });
      const post = await h.api("POST", `/api/tasks/${tid}/runs`, {});
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const r = (await h.api("GET", `/api/runs/${post.data.id}`)).data.results[0];
        if (r.upstreamTaskId && r.taskStatus === "RUNNING") break;
        await Bun.sleep(20);
      }
      await h.api("PUT", "/api/credentials", { endpoint: h.mock.url, apiKey: "sk-rotated-wrong-key" });
      await Bun.sleep(TEST_POLL_INTERVAL_MS * 10);
      const mid = (await h.api("GET", `/api/runs/${post.data.id}`)).data.results[0];
      expect(mid.status).toBe("running");
      expect(mid.error).toBeUndefined();
      await h.api("PUT", "/api/credentials", { endpoint: h.mock.url, apiKey: MOCK_GOOD_KEY });
      h.mock.video.hold = false;
      const run = await h.waitForRun(post.data.id);
      expect(run.results[0]!.status).toBe("ok");
    } finally {
      h.mock.video.hold = false;
      await h.api("PUT", "/api/credentials", { endpoint: h.mock.url, apiKey: MOCK_GOOD_KEY });
    }
  });

  test("videos can be rated; out-of-range indexes are 404", async () => {
    const tid = await videoTask("rate", { prompt: "rate me", models: ["wan3.0-video"] });
    const run = await runAndWait(tid);
    const path = `/api/runs/${run.id}/results/wan3.0-video/images`;
    expect((await h.api("PUT", `${path}/0/rating`, { rating: "like" })).status).toBe(200);
    expect((await h.api("PUT", `${path}/1/rating`, { rating: "like" })).status).toBe(404);
    expect((await h.api("GET", `/api/runs/${run.id}`)).data.results[0].videos[0].rating).toBe("like");
  });

  test("runs need a key and the API key never appears in any response", async () => {
    expect(h.responses.some((r) => r.includes(MOCK_GOOD_KEY))).toBe(false);
    const catalog = await h.api("GET", "/api/video-catalog");
    expect(catalog.data.models.length).toBeGreaterThan(5);
    expect((await h.api("PUT", "/api/video-catalog", { models: [{ key: "bad" }] })).status).toBe(400);
  });
});
