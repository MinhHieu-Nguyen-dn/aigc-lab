/**
 * Aidge translation routes on the real workerd runtime with local D1/R2. Upstream Aidge is
 * mocked at https://mock.aidge with fetchMock (envelope shapes from scripts/mock-aidge.ts);
 * no real API is ever contacted. The routes are exercised through a local Router because the
 * controller wires registerTranslationRoutes into index.ts; /files and the gate go via SELF.
 */
import { env, fetchMock, SELF } from "cloudflare:test";
import { Buffer } from "node:buffer";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Router } from "../../src/server/router.ts";
import type { WorkerContext } from "../src/context.ts";
import { registerTranslationRoutes } from "../src/routes/translations.ts";
import { advanceTranslationJob } from "../src/translation/engine.ts";
import { pollDueTranslationJobs } from "../src/translation/poller.ts";
import { assetKey } from "../src/lib/r2.ts";
import { login } from "./helpers.ts";

const ORIGIN = "https://mock.aidge";
const RPC_PATH = "/?Format=JSON";

const background: Promise<unknown>[] = [];
function testContext(): WorkerContext {
  return { env, db: env.DB, media: env.MEDIA, waitUntil: (p) => void background.push(p) };
}
const drainBackground = async () => { await Promise.allSettled(background.splice(0)); };

const router = new Router<WorkerContext>();
registerTranslationRoutes(router);

/** Calls the translation router exactly like index.ts does (same error rendering). */
async function tapi(method: string, path: string, body?: unknown): Promise<Response> {
  const req = new Request(`https://example.com${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await router.handle(req, new URL(req.url).pathname, testContext());
  return res ?? new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
}
const jobOf = async (res: Response) => (await res.json()) as Record<string, any>;

const envelope = (data?: unknown, ok = true, code = "Success", message = "success") => ({
  RequestId: crypto.randomUUID(), Code: code, Message: message, Success: ok, ...(data !== undefined ? { Data: data } : {}),
});
const mockRpc = (status: number, body: object) =>
  fetchMock.get(ORIGIN).intercept({ method: "POST", path: RPC_PATH }).reply(status, body);
const mockFile = (path: string, bytes: Uint8Array, contentType: string) =>
  fetchMock.get(ORIGIN).intercept({ method: "GET", path }).reply(200, Buffer.from(bytes), { headers: { "content-type": contentType } });

/** PNG signature + IHDR (+ empty IEND): enough for the format sniffer; bytes are compared verbatim. */
function pngBytes(width = 32, height = 24): Uint8Array {
  const b = new Uint8Array(45);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  v.setUint32(16, width);
  v.setUint32(20, height);
  b.set([8, 2, 0, 0, 0], 24);
  b.set([0x49, 0x45, 0x4e, 0x44], 37);
  return b;
}
const MP4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d]);
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x64]);

const IMAGE_BODY = { imageUrl: "https://example.com/in.png", sourceLanguage: "zh", targetLanguage: "en" };
const VIDEO_BODY = { videoUrl: "https://example.com/in.mp4", capabilities: ["speech"], sourceLanguage: "zh", targetLanguage: "en" };
const agePoll = (id: string) =>
  env.DB.prepare("UPDATE translation_jobs SET last_poll_at = ? WHERE id = ?").bind(new Date(Date.now() - 60_000).toISOString(), id).run();

beforeAll(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
beforeEach(async () => { await env.DB.prepare("DELETE FROM translation_jobs").run(); });
afterEach(async () => { await drainBackground(); fetchMock.assertNoPendingInterceptors(); });

describe("aidge languages", () => {
  it("serves the shared language catalog", async () => {
    const res = await tapi("GET", "/api/aidge/languages");
    expect(res.status).toBe(200);
    const cat = await res.json() as any;
    expect(cat.image.source[0].code).toBe("auto");
    expect(cat.image.target.map((l: any) => l.code)).toContain("vi");
    expect(cat.video.target.find((l: any) => l.code === "vi").capabilities).toEqual(["speech", "visual"]);
  });
});

describe("image translation", () => {
  it("create -> step -> done with R2-backed /files URL, then delete removes the objects", async () => {
    const created = await tapi("POST", "/api/translations/image", IMAGE_BODY);
    expect(created.status).toBe(202);
    const job = await jobOf(created);
    expect(job.status).toBe("running");
    expect(job.kind).toBe("image");
    expect(job.estimatedCostUsd).toBeNull();
    expect(job.request.headers.authorization).toBe("Bearer <API key hidden>");
    expect(job.request.params.ImageUrl).toBe(IMAGE_BODY.imageUrl);
    expect(JSON.stringify(job)).not.toContain("aidge-test-key");

    const png = pngBytes();
    const fileUrl = `${ORIGIN}/files/result-0.png?Expires=1&Signature=mock`;
    const resultList = [{ Language: "en", FileUrl: fileUrl }];
    mockRpc(200, envelope({
      UsageMap: { ProcessedImageCount: 1 },
      ResultList: resultList,
      GenFiles: [{ EditInfo: { TextAreas: [{ Content: "源文本", Texts: [
        { Value: "源文本", Language: "zh", Valid: true },
        { Value: "Translated text", Language: "en", Valid: true },
      ] }] }, ResultList: resultList }],
    }));
    mockFile("/files/result-0.png?Expires=1&Signature=mock", png, "image/png");

    const stepped = await tapi("POST", `/api/translations/${job.id}/step`);
    expect(stepped.status).toBe(200);
    const done = await jobOf(stepped);
    expect(done.status).toBe("done");
    expect(done.estimatedCostUsd).toBe(0.013);
    expect(done.result.sourceUrl).toBe(IMAGE_BODY.imageUrl);
    expect(done.result.textAreas).toEqual([{ source: "源文本", translated: "Translated text" }]);
    const image = done.result.images[0];
    expect(image.language).toBe("en");
    expect(image.remoteUrl).toBe(fileUrl);
    expect(image.url).toMatch(/^\/files\/translations\/tj_[0-9a-f]{12}\/en-0\.png$/);

    // Bytes really live in R2 and are served through the gated /files route.
    const rel = decodeURIComponent(image.url.slice("/files/".length));
    const obj = await env.MEDIA.get(assetKey(rel));
    expect(obj).not.toBeNull();
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(png);
    const cookie = await login();
    const served = await SELF.fetch(`https://example.com${image.url}`, { headers: { cookie } });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png);

    const del = await tapi("DELETE", `/api/translations/${job.id}`);
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ deleted: true });
    expect((await env.MEDIA.list({ prefix: assetKey(`translations/${job.id}/`) })).objects).toHaveLength(0);
    expect((await tapi("GET", `/api/translations/${job.id}`)).status).toBe(404);
  });

  it("fails the job on a rejected key (failure envelope)", async () => {
    const job = await jobOf(await tapi("POST", "/api/translations/image", IMAGE_BODY));
    mockRpc(401, envelope(undefined, false, "InvalidApiKey", "The API key is invalid."));
    const failed = await jobOf(await tapi("POST", `/api/translations/${job.id}/step`));
    expect(failed.status).toBe("error");
    expect(failed.error.code).toBe("InvalidApiKey");
    expect(failed.error.message).toContain("The API key is invalid.");
    expect(failed.estimatedCostUsd).toBeNull();
    expect(JSON.stringify(failed)).not.toContain("aidge-test-key");
  });

  it("refuses creation when the server key is empty", async () => {
    const saved = env.AIDGE_API_KEY;
    try {
      (env as any).AIDGE_API_KEY = "";
      const res = await tapi("POST", "/api/translations/image", IMAGE_BODY);
      expect(res.status).toBe(400);
      expect((await res.json() as any).error).toContain("Aidge API key is not configured");
    } finally {
      (env as any).AIDGE_API_KEY = saved;
    }
  });

  it("the lease prevents double execution of one job", async () => {
    const job = await jobOf(await tapi("POST", "/api/translations/image", IMAGE_BODY));
    mockRpc(200, envelope({ UsageMap: { ProcessedImageCount: 1 }, ResultList: [{ Language: "en", FileUrl: `${ORIGIN}/files/result-0.png` }] }));
    mockFile("/files/result-0.png", pngBytes(), "image/png");
    const ctx = testContext();
    const [a, b] = await Promise.all([advanceTranslationJob(ctx, job.id), advanceTranslationJob(ctx, job.id)]);
    expect([a.status, b.status].sort()).toEqual(["done", "running"]);
    expect((await jobOf(await tapi("GET", `/api/translations/${job.id}`))).status).toBe("done");
    // Exactly one upstream call: afterEach asserts no pending (unconsumed) interceptors.
  });
});

describe("video translation", () => {
  it("submit -> poll -> COMPLETED via cron helper downloads video and audio into R2", async () => {
    const job = await jobOf(await tapi("POST", "/api/translations/video", VIDEO_BODY));
    expect(job.status).toBe("running");

    mockRpc(200, envelope({ TaskId: "task-123" }));
    const submitted = await jobOf(await tapi("POST", `/api/translations/${job.id}/step`));
    expect(submitted.status).toBe("running");
    expect(submitted.upstreamTaskId).toBe("task-123");

    mockRpc(200, envelope({ Status: "IN_PROGRESS" }));
    expect((await jobOf(await tapi("POST", `/api/translations/${job.id}/step`))).status).toBe("running");

    await agePoll(job.id);
    const result = { duration: 12.5, videoUrl: `${ORIGIN}/files/video.mp4`, targetAudioUrl: `${ORIGIN}/files/audio.mp3` };
    mockRpc(200, envelope({ Status: "COMPLETED", Result: JSON.stringify(result), UsageMap: { SpeechTranslationSeconds: 12.5 } }));
    mockFile("/files/video.mp4", MP4, "video/mp4");
    mockFile("/files/audio.mp3", MP3, "audio/mpeg");
    const visited = await pollDueTranslationJobs(testContext(), 10, { downloads: true });
    expect(visited).toBe(1);

    const done = await jobOf(await tapi("GET", `/api/translations/${job.id}`));
    expect(done.status).toBe("done");
    expect(done.result.videoUrl).toBe(`/files/translations/${job.id}/video.mp4`);
    expect(done.result.audioUrl).toBe(`/files/translations/${job.id}/audio.mp3`);
    expect(done.result.remoteVideoUrl).toBe(`${ORIGIN}/files/video.mp4`);
    expect(done.result.durationSec).toBe(12.5);
    expect(done.result.upstreamStatus).toBe("COMPLETED");
    expect(done.estimatedCostUsd).toBe(0.1875);
    for (const [name, bytes] of [["video.mp4", MP4], ["audio.mp3", MP3]] as const) {
      const obj = await env.MEDIA.get(assetKey(`translations/${job.id}/${name}`));
      expect(obj, name).not.toBeNull();
      expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(bytes);
    }
  });

  it("records Aidge's error when the task reports FAILED (Success:true envelope)", async () => {
    const job = await jobOf(await tapi("POST", "/api/translations/video", VIDEO_BODY));
    mockRpc(200, envelope({ TaskId: "task-fail" }));
    await tapi("POST", `/api/translations/${job.id}/step`);
    mockRpc(200, envelope({ Status: "failed", Error: { ErrorCode: "VideoDownloadFailed", ErrorMessage: "Failed to download the video" } }));
    const failed = await jobOf(await tapi("POST", `/api/translations/${job.id}/step`));
    expect(failed.status).toBe("error");
    expect(failed.error.code).toBe("VideoDownloadFailed");
    expect(failed.result.upstreamStatus).toBe("failed");
    expect(failed.result.videoUrl).toBeNull();
  });

  it("GET schedules a quick poll that queries without downloading", async () => {
    const job = await jobOf(await tapi("POST", "/api/translations/video", VIDEO_BODY));
    mockRpc(200, envelope({ TaskId: "task-quick" }));
    await tapi("POST", `/api/translations/${job.id}/step`);

    // Fresh last_poll_at: the read must NOT poll (no interceptors registered).
    await tapi("GET", `/api/translations/${job.id}`);
    await drainBackground();
    expect((await jobOf(await tapi("GET", `/api/translations/${job.id}`))).status).toBe("running");
    await drainBackground();

    // Stale poll: the read quick-queries COMPLETED but defers downloads (no file interceptors).
    await agePoll(job.id);
    const result = { duration: 12.5, videoUrl: `${ORIGIN}/files/video.mp4` };
    mockRpc(200, envelope({ Status: "COMPLETED", Result: JSON.stringify(result) }));
    const read = await jobOf(await tapi("GET", `/api/translations/${job.id}`));
    expect(read.status).toBe("running");
    await drainBackground();
    const after = await jobOf(await tapi("GET", `/api/translations/${job.id}`));
    expect(after.status).toBe("running"); // completion left to a step or the cron
    expect((await env.MEDIA.list({ prefix: assetKey(`translations/${job.id}/`) })).objects).toHaveLength(0);
    await drainBackground();
  });
});

describe("listing, validation and gate", () => {
  it("filters by kind and rejects invalid input", async () => {
    const image = await jobOf(await tapi("POST", "/api/translations/image", IMAGE_BODY));
    const video = await jobOf(await tapi("POST", "/api/translations/video", VIDEO_BODY));
    const images = await (await tapi("GET", "/api/translations?kind=image")).json() as any;
    expect(images.jobs.map((j: any) => j.id)).toContain(image.id);
    expect(images.jobs.every((j: any) => j.kind === "image")).toBe(true);
    const videos = await (await tapi("GET", "/api/translations?kind=video")).json() as any;
    expect(videos.jobs.map((j: any) => j.id)).toEqual([video.id]);
    const all = await (await tapi("GET", "/api/translations")).json() as any;
    expect(all.jobs).toHaveLength(2);
    expect((await tapi("GET", "/api/translations?kind=bogus")).status).toBe(400);
    expect((await tapi("POST", "/api/translations/image", { ...IMAGE_BODY, imageUrl: "" })).status).toBe(400);
    expect((await tapi("POST", "/api/translations/image", { ...IMAGE_BODY, targetLanguage: "zh" })).status).toBe(400);
    expect((await tapi("POST", "/api/translations/video", { ...VIDEO_BODY, capabilities: [] })).status).toBe(400);
    expect((await tapi("GET", "/api/translations/tj_missing")).status).toBe(404);
  });

  it("the password gate covers the translation API paths", async () => {
    const res = await SELF.fetch("https://example.com/api/translations");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });
});
