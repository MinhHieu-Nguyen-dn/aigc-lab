/**
 * Ad canvas routes on the real workerd runtime (local R2/D1/assets bindings, fetchMock for
 * every upstream call — no real APIs). The handler is dispatched directly with a context
 * built from the test bindings; the /canvas wiring in src/index.ts is owned by the controller.
 * The gate in front of it is exercised through SELF + the shared login helper.
 */
import { env, fetchMock, SELF } from "cloudflare:test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCanvasHandler } from "../src/routes/canvas.ts";
import type { WorkerContext } from "../src/context.ts";
import { login } from "./helpers.ts";
import { MAX_RECORDING_BYTES } from "../../src/server/canvas-run-policy.ts";

const handle = createCanvasHandler();
const testEnv = env as unknown as Env;
const ctx: WorkerContext = { env: testEnv, db: testEnv.DB, media: testEnv.MEDIA, waitUntil: () => {} };
const RUN = "run-20260101-000000";

function call(path: string, init?: RequestInit): Promise<Response> {
  const url = new URL("https://example.com" + path);
  return handle(new Request(url, init), url.pathname, ctx);
}
const post = (path: string, body: unknown): Promise<Response> =>
  call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
afterEach(() => fetchMock.assertNoPendingInterceptors());
afterAll(() => fetchMock.deactivate());

describe("canvas status and gate", () => {
  it("reports ffmpeg unavailable and saved credentials (never the key)", async () => {
    const res = await call("/canvas/local/status");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain("sk-test-key");
    expect(JSON.parse(body)).toEqual({ ok: true, ffmpeg: null, ffmpegUnavailable: true, outDir: "canvas", creds: true, host: "https://mock.modelstudio" });
  });

  it("gate still blocks anonymous canvas data calls; login works", async () => {
    const anon = await SELF.fetch("https://example.com/canvas/api/runs");
    expect(anon.status).toBe(401);
    const cookie = await login();
    expect(cookie).toMatch(/^aigc_auth=\d+\.[0-9a-f]{64}$/);
  });

  it("split and merge are disabled with 501", async () => {
    for (const step of ["split", "merge"]) {
      const res = await post(`/canvas/local/${step}`, {});
      expect(res.status).toBe(501);
      expect((await res.json() as { error: string }).error).toBe(
        "ffmpeg is not available on this deployment (Cloudflare Workers); the canvas split/merge steps are disabled.");
    }
  });
});

describe("recordings and output", () => {
  it("save-json stores run.json/meta.json; output serves them with byte ranges", async () => {
    const runBody = { brief: { product: "Demo product" }, concept: { data: { title: "My ad" } } };
    const saved = await post(`/canvas/local/save-json?run=${RUN}&name=run.json`, runBody);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ok: true, path: `/output/${RUN}/run.json` });
    const meta = { runId: RUN, title: "My ad", savedAt: 1700000000000, complete: true, video: "wan2.5", totalMs: 1000 };
    expect((await post(`/canvas/local/save-json?run=${RUN}&name=meta.json`, meta)).status).toBe(200);

    const full = await call(`/canvas/output/${RUN}/run.json`);
    expect(full.status).toBe(200);
    expect(full.headers.get("cache-control")).toBe("no-cache");
    expect(await full.json()).toEqual(runBody);
    const part = await call(`/canvas/output/${RUN}/run.json`, { headers: { range: "bytes=0-3" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toMatch(/^bytes 0-3\/\d+$/);
    expect((await part.text()).length).toBe(4);

    expect((await call(`/canvas/output/${RUN}/missing.png`)).status).toBe(404);
    expect((await call("/canvas/output/bad-run/run.json")).status).toBe(404);
  });

  it("refuses recording bodies over the shared 5 MB cap", async () => {
    const big = { blob: "x".repeat(MAX_RECORDING_BYTES) };
    const res = await post(`/canvas/local/save-json?run=${RUN}&name=run.json`, big);
    expect(res.status).toBe(413);
  });

  it("rejects a mismatched meta runId and non-recording names", async () => {
    expect((await post(`/canvas/local/save-json?run=${RUN}&name=meta.json`, { runId: "run-20260102-000000" })).status).toBe(400);
    expect((await post(`/canvas/local/save-json?run=${RUN}&name=evil.json`, {})).status).toBe(400);
    expect((await post(`/canvas/local/save-json?run=nope&name=run.json`, {})).status).toBe(400);
  });
});

describe("gallery", () => {
  it("lists seeded demos and live runs, newest first, and serves demo media with ranges", async () => {
    const demoRun = "run-20260102-030405";
    await testEnv.MEDIA.put(`demos/${demoRun}/run.json`, JSON.stringify({ brief: { product: "Seeded" } }));
    await testEnv.MEDIA.put(`demos/${demoRun}/meta.json`, JSON.stringify({ runId: demoRun, title: "Seeded demo", savedAt: 1800000000000, complete: true }));
    await testEnv.MEDIA.put(`demos/${demoRun}/clip.mp4`, new Uint8Array([1, 2, 3, 4, 5]), { httpMetadata: { contentType: "video/mp4" } });
    await post(`/canvas/local/save-json?run=${RUN}&name=meta.json`, { runId: RUN, title: "Live run", savedAt: 1700000000000 });
    await post(`/canvas/local/save-json?run=${RUN}&name=run.json`, { brief: { product: "Live" } });

    const res = await call("/canvas/api/runs");
    expect(res.status).toBe(200);
    const { runs } = await res.json() as { runs: { runId: string; title: string; savedAt: number }[] };
    expect(runs.map((r) => r.runId)).toEqual([demoRun, RUN]);
    expect(runs[0]!.title).toBe("Seeded demo");

    const clip = await call(`/canvas/output/${demoRun}/clip.mp4`, { headers: { range: "bytes=1-2" } });
    expect(clip.status).toBe(206);
    expect(clip.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await clip.arrayBuffer())).toEqual(new Uint8Array([2, 3]));
  });
});

describe("gallery size caps", () => {
  it("lists a huge run.json with a bare card and skips an oversized meta.json", async () => {
    const huge = "run-20260103-000000";
    await testEnv.MEDIA.put(`assets/canvas/${huge}/run.json`, JSON.stringify({ pad: "z".repeat(8 * 1024 * 1024 + 16) }));
    const bigMeta = "run-20260104-000000";
    await testEnv.MEDIA.put(`assets/canvas/${bigMeta}/run.json`, JSON.stringify({ brief: { product: "Big meta" }, concept: { data: { title: "From run" } } }));
    await testEnv.MEDIA.put(`assets/canvas/${bigMeta}/meta.json`, JSON.stringify({ runId: bigMeta, title: "Huge meta", pad: "m".repeat(2 * 1024 * 1024) }));
    const res = await call("/canvas/api/runs");
    const { runs } = await res.json() as { runs: { runId: string; title: string; complete: boolean; thumb: string | null }[] };
    expect(runs.find((r) => r.runId === huge)).toMatchObject({ title: huge, complete: false, thumb: null });
    expect(runs.find((r) => r.runId === bigMeta)).toMatchObject({ title: "From run" });
  });
});

describe("save (download into R2)", () => {
  it("streams an allowed result URL into the run and reports the byte count", async () => {
    fetchMock.get("https://mock.modelstudio").intercept({ path: "/result.png", method: "GET" }).reply(200, "hello");
    const res = await post("/canvas/local/save", { url: "https://mock.modelstudio/result.png", run: RUN, name: "img.png" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: `/output/${RUN}/img.png`, file: "img.png", bytes: 5 });
    const out = await call(`/canvas/output/${RUN}/img.png`);
    expect(await out.text()).toBe("hello");
    expect(out.headers.get("content-type")).toBe("image/png");
  });

  it("accepts https *.aliyuncs.com result URLs", async () => {
    fetchMock.get("https://bucket.oss-cn-hangzhou.aliyuncs.com").intercept({ path: "/x.mp4", method: "GET" }).reply(200, "video");
    const res = await post("/canvas/local/save", { url: "https://bucket.oss-cn-hangzhou.aliyuncs.com/x.mp4", run: RUN, name: "v.mp4" });
    expect(res.status).toBe(200);
    expect((await res.json() as { bytes: number }).bytes).toBe(5);
  });

  it("refuses other origins and bad names", async () => {
    expect((await post("/canvas/local/save", { url: "https://evil.example.com/x.png", run: RUN, name: "x.png" })).status).toBe(400);
    expect((await post("/canvas/local/save", { url: "https://mock.modelstudio/x.png", run: RUN, name: "../x.png" })).status).toBe(400);
  });

  it("refuses non-OSS aliyuncs hosts and plain http (shared OSS allowlist)", async () => {
    for (const url of [
      "https://ecs.aliyuncs.com/x.png", "https://aliyuncs.com/x.png", "https://ram.aliyuncs.com/x.png",
      "http://bucket.oss-cn-hangzhou.aliyuncs.com/x.png", "https://user:pw@x.oss-cn-beijing.aliyuncs.com/a.png",
    ]) expect((await post("/canvas/local/save", { url, run: RUN, name: "x.png" })).status, url).toBe(400);
  });
});

describe("proxy", () => {
  it("refuses non-allowlisted paths, long queries, non-JSON posts and other methods", async () => {
    expect((await call("/canvas/proxy/api/v1/secret")).status).toBe(403);
    expect((await call(`/canvas/proxy/api/v1/models?${"a".repeat(2001)}`)).status).toBe(414);
    const bad = await call("/canvas/proxy/api/v1/models", { method: "POST", headers: { "content-type": "text/plain" }, body: "x" });
    expect(bad.status).toBe(415);
    expect((await call("/canvas/proxy/api/v1/models", { method: "PUT" })).status).toBe(405);
  });

  it("forwards only the exact canvas call paths, not whole subtrees", async () => {
    for (const path of [
      "/canvas/proxy/compatible-mode/v1/files",
      "/canvas/proxy/compatible-mode/v1/chat/completions/x",
      "/canvas/proxy/api/v1/services/aigc/text-generation/generation",
      "/canvas/proxy/api/v1/services/aigc/video-generation/video-synthesis/extra",
      "/canvas/proxy/api/v1/tasks/a/b",
      "/canvas/proxy/compatible-mode/v1//models",
    ]) expect((await call(path)).status, path).toBe(403);
  });

  it("accepts the exact chat completions path with a JSON body", async () => {
    fetchMock.get("https://mock.modelstudio")
      .intercept({ path: "/compatible-mode/v1/chat/completions", method: "POST" }).reply(200, "ok");
    const res = await call("/canvas/proxy/compatible-mode/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "qwen", messages: [] }),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("adds the key upstream, forwards the query and scrubs the key from the body", async () => {
    fetchMock.get("https://mock.modelstudio")
      .intercept({ path: "/api/v1/models?foo=bar", method: "GET" })
      .reply(200, "before sk-test-key after", { headers: { "content-type": "application/json" } });
    const res = await call("/canvas/proxy/api/v1/models?foo=bar");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("before *** after");
  });
});

describe("upload to temporary storage", () => {
  const policy = {
    policy: "p", signature: "s", upload_dir: "dir", upload_host: "https://mock-oss.oss-cn-hangzhou.aliyuncs.com",
    oss_access_key_id: "ak", x_oss_object_acl: "private", x_oss_forbid_overwrite: "true",
  };

  it("streams a run file through getPolicy + multipart and returns oss://", async () => {
    await testEnv.MEDIA.put(`assets/canvas/${RUN}/ref.png`, new Uint8Array([1, 2, 3]));
    fetchMock.get("https://mock.modelstudio")
      .intercept({ path: "/api/v1/uploads?action=getPolicy&model=wan2.5", method: "GET" }).reply(200, { data: policy });
    fetchMock.get("https://mock-oss.oss-cn-hangzhou.aliyuncs.com").intercept({ path: "/", method: "POST" }).reply(200, "");
    const res = await post("/canvas/local/upload", { run: RUN, file: "ref.png", model: "wan2.5" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "oss://dir/ref.png" });
  });

  it("scrubs the API key from policy error messages", async () => {
    await testEnv.MEDIA.put(`assets/canvas/${RUN}/ref.png`, new Uint8Array([1]));
    fetchMock.get("https://mock.modelstudio")
      .intercept({ path: "/api/v1/uploads?action=getPolicy&model=wan2.5", method: "GET" })
      .reply(401, { message: "invalid key sk-test-key" });
    const res = await post("/canvas/local/upload", { run: RUN, file: "ref.png", model: "wan2.5" });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("sk-test-key");
    expect(text).toContain("***");
  });

  it("404s a missing run file before any upstream call", async () => {
    expect((await post("/canvas/local/upload", { run: RUN, file: "gone.png", model: "wan2.5" })).status).toBe(404);
  });
});

describe("static pages", () => {
  it("serves /canvas/ and /canvas/demos via assets, 308s /canvas, JSON-404s unknown paths", async () => {
    const root = await call("/canvas/");
    expect(root.status).toBe(200);
    expect(root.headers.get("content-type")).toContain("text/html");
    const demos = await call("/canvas/demos");
    expect(demos.status).toBe(200);
    expect(demos.headers.get("content-type")).toContain("text/html");
    const redirect = await call("/canvas");
    expect(redirect.status).toBe(308);
    expect(redirect.headers.get("location")).toBe("/canvas/");
    const missing = await call("/canvas/definitely-missing.js");
    expect(missing.status).toBe(404);
    expect((await missing.json() as { error: string }).error).toBe("Not found");
  });
});
