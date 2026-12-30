/** Image/video run lifecycle with a mocked Model Studio: start -> step -> R2-backed results. */
import { SELF, env, fetchMock } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { SUBMIT_MAX_ATTEMPTS } from "../../src/server/video-task-client.ts";
import type { WorkerContext } from "../src/context.ts";
import { SubrequestBudget } from "../src/lib/subrequest-budget.ts";
import { advanceRunningRuns } from "../src/runs/advance.ts";
import { findRunResult } from "../src/store/runs.ts";
import { api, login } from "./helpers.ts";

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const MP4 = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

async function makeTask(cookie: string, kind: "image" | "video"): Promise<{ pid: string; tid: string }> {
  const project = await (await api("POST", "/api/projects", cookie, { name: "Runs" })).json() as { id: string };
  const task = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "T", kind })).json() as { id: string };
  await api("PATCH", `/api/tasks/${task.id}`, cookie, { prompt: "a calm product shot" });
  return { pid: project.id, tid: task.id };
}

describe("image runs", () => {
  it("start -> step generates into R2 and serves via /files", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "image");
    fetchMock.get("https://mock.modelstudio").intercept({ method: "POST", path: "/api/v1/services/aigc/multimodal-generation/generation" })
      .reply(200, { request_id: "req_img", output: { choices: [{ message: { content: [{ image: "https://mock.modelstudio/out.png" }] } }] }, usage: { image_count: 1 } });
    fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/out.png" })
      .reply(200, PNG.buffer, { headers: { "content-type": "image/png" } });

    const started = await api("POST", `/api/tasks/${tid}/runs`, cookie, { models: ["qwen-image-3.0"] });
    expect(started.status).toBe(202);
    const run = await started.json() as { id: string; status: string; results: { status: string }[] };
    expect(run.results[0]!.status).toBe("pending");

    const stepped = await api("POST", `/api/runs/${run.id}/step`, cookie);
    expect(stepped.status).toBe(200);
    const done = await stepped.json() as { status: string; results: { status: string; images: { url: string; width: number }[]; estCost: number }[] };
    expect(done.status).toBe("done");
    expect(done.results[0]!.status).toBe("ok");
    expect(done.results[0]!.images[0]!.width).toBe(1);
    expect(done.results[0]!.estCost).toBeGreaterThan(0);

    const url = done.results[0]!.images[0]!.url;
    expect(url).toMatch(/^\/files\/projects\//);
    const file = await SELF.fetch(`https://example.com${url}`, { headers: { cookie } });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    await file.arrayBuffer(); // consume the R2 stream so isolated storage can close

    // Expired object -> clean placeholder, flagged on read.
    const key = "assets/" + decodeURIComponent(url.slice("/files/".length));
    await env.MEDIA.delete(key);
    const gone = await SELF.fetch(`https://example.com${url}`, { headers: { cookie } });
    expect(gone.status).toBe(200);
    expect(gone.headers.get("content-type")).toBe("image/svg+xml");
    expect(gone.headers.get("x-asset-expired")).toBe("1");
    await gone.arrayBuffer();
  });

  it("a model deleted while its result is queued still generates", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "image");
    fetchMock.get("https://mock.modelstudio").intercept({ method: "POST", path: "/api/v1/services/aigc/multimodal-generation/generation" })
      .reply(200, { request_id: "req_del", output: { choices: [{ message: { content: [{ image: "https://mock.modelstudio/del.png" }] } }] }, usage: { image_count: 1 } });
    fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/del.png" })
      .reply(200, PNG.buffer, { headers: { "content-type": "image/png" } });

    const started = await api("POST", `/api/tasks/${tid}/runs`, cookie, { models: ["qwen-image-3.0"] });
    const run = await started.json() as { id: string; results: Record<string, unknown>[] };
    expect(run.results[0]).not.toHaveProperty("modelSpec");

    const catalog = await (await api("GET", "/api/catalog", cookie)).json() as { models: { key: string }[]; refTemplate: string };
    const without = { ...catalog, models: catalog.models.filter((m) => m.key !== "qwen-image-3.0") };
    expect((await api("PUT", "/api/catalog", cookie, without)).status).toBe(200);

    const done = await (await api("POST", `/api/runs/${run.id}/step`, cookie)).json() as { results: { status: string; error?: string; estCost: number }[] };
    expect(done.results[0]!.error).toBeUndefined();
    expect(done.results[0]!.status).toBe("ok");
    expect(done.results[0]!.estCost).toBeGreaterThan(0);
    expect(done.results[0]).not.toHaveProperty("modelSpec");
  });

  it("a Qwen Image 3.5 run sends its settings and bills reference images once", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "image");
    await api("PATCH", `/api/tasks/${tid}`, cookie, { promptExtend: true });
    const upload = await SELF.fetch(`https://example.com/api/tasks/${tid}/refs?filename=ref.png`, {
      method: "POST", headers: { cookie, "content-type": "image/png", "content-length": String(PNG.byteLength) }, body: PNG,
    });
    expect(upload.status).toBe(201);
    let sent: { model: string; parameters: Record<string, unknown> } | undefined;
    fetchMock.get("https://mock.modelstudio").intercept({
      method: "POST", path: "/api/v1/services/aigc/multimodal-generation/generation",
      body: (raw) => { sent = JSON.parse(raw); return true; },
    }).reply(200, {
      request_id: "req_35", output: { choices: [{ message: { content: [{ image: "https://mock.modelstudio/q35.png" }] } }] },
      usage: { input_image_count: 1, output_image_count: 1, output_width: 1024, output_height: 1024 },
    });
    fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/q35.png" })
      .reply(200, PNG.buffer, { headers: { "content-type": "image/png" } });

    const run = await (await api("POST", `/api/tasks/${tid}/runs`, cookie, { models: ["qwen-image-3.5-fast"] })).json() as { id: string };
    const done = await (await api("POST", `/api/runs/${run.id}/step`, cookie)).json() as { results: { status: string; imageCount: number; estCost: number }[] };
    expect(done.results[0]).toMatchObject({ status: "ok", imageCount: 1, estCost: 0.02 });
    expect(sent).toMatchObject({ model: "qwen-image-3.5", parameters: { prompt_extend: true, prompt_extend_mode: "direct", enable_thinking: false } });
  });

  it("compile preview and skipped models never call the API", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "image");
    const compile = await api("POST", `/api/tasks/${tid}/compile`, cookie, { models: ["qwen-image-3.0"] });
    expect(compile.status).toBe(200);
    const body = await compile.json() as { kind: string; perModel: Record<string, { ok: boolean }> };
    expect(body.kind).toBe("image");
    expect(body.perModel["qwen-image-3.0"]!.ok).toBe(true);
  });
});

describe("video runs", () => {
  it("submit -> poll -> MP4 in R2; expired video is flagged", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "video");
    fetchMock.get("https://mock.modelstudio").intercept({ method: "POST", path: "/api/v1/services/aigc/video-generation/video-synthesis" })
      .reply(200, { request_id: "req_vid", output: { task_id: "task_1", task_status: "PENDING" } });
    fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/api/v1/tasks/task_1" })
      .reply(200, { request_id: "req_poll", output: { task_status: "SUCCEEDED", video_url: "https://mock.modelstudio/v.mp4", submit_time: "2026-12-08 00:00:00", end_time: "2026-12-08 00:01:00" }, usage: { video_duration: 5 } });
    fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/v.mp4" })
      .reply(200, MP4.buffer, { headers: { "content-type": "video/mp4" } });

    const started = await api("POST", `/api/tasks/${tid}/runs`, cookie, {});
    expect(started.status).toBe(202);
    const run = await started.json() as { id: string; kind: string; results: { modelKey: string; status: string }[] };
    expect(run.kind).toBe("video");
    const modelKey = run.results[0]!.modelKey;

    const submitted = await (await api("POST", `/api/runs/${run.id}/step`, cookie)).json() as { results: { status: string; upstreamTaskId?: string }[] };
    expect(submitted.results[0]!.status).toBe("running");
    expect(submitted.results[0]!.upstreamTaskId).toBe("task_1");

    // Make the poll due (step driver throttles polls to one per 10s).
    await env.DB.prepare("UPDATE run_results SET last_poll_at = ? WHERE run_id = ? AND model_key = ?")
      .bind(new Date(Date.now() - 60_000).toISOString(), run.id, modelKey).run();
    const polled = await (await api("POST", `/api/runs/${run.id}/step`, cookie)).json() as { status: string; results: { status: string; videos: { url: string; bytes: number }[] }[] };
    expect(polled.status).toBe("done");
    expect(polled.results[0]!.status, (polled.results[0] as { error?: string }).error ?? "").toBe("ok");
    const url = polled.results[0]!.videos[0]!.url;
    const file = await SELF.fetch(`https://example.com${url}`, { headers: { cookie, range: "bytes=0-3" } });
    expect(file.status).toBe(206);
    expect(file.headers.get("content-range")).toMatch(/^bytes 0-3\//);
    await file.arrayBuffer();

    await env.MEDIA.delete("assets/" + decodeURIComponent(url.slice("/files/".length)));
    const flagged = await (await api("GET", `/api/runs/${run.id}`, cookie)).json() as { results: { videos: { expired?: boolean }[] }[] };
    expect(flagged.results[0]!.videos[0]!.expired).toBe(true);
    const gone = await SELF.fetch(`https://example.com${url}`, { headers: { cookie } });
    expect(gone.status).toBe(410);
    await gone.arrayBuffer();
  });
});

describe("video submit retries", () => {
  const ctx: WorkerContext = { env, db: env.DB, media: env.MEDIA, waitUntil: () => {} };
  const SYNTHESIS = "/api/v1/services/aigc/video-generation/video-synthesis";
  const mockCreate = (status: number, body: object) =>
    fetchMock.get("https://mock.modelstudio").intercept({ method: "POST", path: SYNTHESIS }).reply(status, body);
  const throttled = { request_id: "req_429", code: "Throttling.RateQuota", message: "Requests rate limit exceeded." };

  async function startVideoRun(): Promise<{ cookie: string; runId: string; modelKey: string }> {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "video");
    const run = await (await api("POST", `/api/tasks/${tid}/runs`, cookie, { models: ["wan3.0-video"] })).json() as { id: string };
    return { cookie, runId: run.id, modelKey: "wan3.0-video" };
  }
  const stored = async (runId: string, modelKey: string) => (await findRunResult(ctx, runId, modelKey))!.result;
  const makeRetryDue = (runId: string) =>
    env.DB.prepare("UPDATE run_results SET data = json_set(data, '$.submitRetry.retryAt', 0) WHERE run_id = ?").bind(runId).run();

  it("a 429 returns the result to pending; it is resubmitted only after the backoff", async () => {
    const { cookie, runId, modelKey } = await startVideoRun();
    mockCreate(429, throttled);
    await (await api("POST", `/api/runs/${runId}/step`, cookie)).json();
    const waiting = await stored(runId, modelKey);
    expect(waiting.status).toBe("pending");
    expect(waiting.error).toBeUndefined();
    expect(waiting.submitRetry!.attempts).toBe(1);
    expect(waiting.submitRetry!.retryAt).toBeGreaterThan(Date.now());

    // Not due yet: neither a client step nor the cron tick calls upstream or spends budget.
    await (await api("POST", `/api/runs/${runId}/step`, cookie)).json();
    const budget = new SubrequestBudget(10);
    await advanceRunningRuns(ctx, budget);
    expect(budget.left).toBe(10);
    expect(await stored(runId, modelKey)).toEqual(waiting);

    await makeRetryDue(runId);
    mockCreate(200, { request_id: "req_ok", output: { task_id: "task_retry", task_status: "PENDING" } });
    await advanceRunningRuns(ctx, budget);
    const submitted = await stored(runId, modelKey);
    expect(submitted).toMatchObject({ status: "running", upstreamTaskId: "task_retry", httpStatus: 200 });
    expect(submitted.submitRetry).toBeUndefined();
    fetchMock.assertNoPendingInterceptors();
  });

  it("gives up with the upstream error once the attempts are used up", async () => {
    const { cookie, runId, modelKey } = await startVideoRun();
    for (let attempt = 1; attempt <= SUBMIT_MAX_ATTEMPTS; attempt++) {
      if (attempt > 1) await makeRetryDue(runId);
      mockCreate(429, throttled);
      await (await api("POST", `/api/runs/${runId}/step`, cookie)).json();
    }
    expect(await stored(runId, modelKey)).toMatchObject({
      status: "error", httpStatus: 429,
      error: `Throttling.RateQuota: Requests rate limit exceeded. (gave up after ${SUBMIT_MAX_ATTEMPTS} attempts)`,
    });
    const run = await (await api("GET", `/api/runs/${runId}`, cookie)).json() as { status: string };
    expect(run.status).toBe("done");
    fetchMock.assertNoPendingInterceptors();
  });
});
