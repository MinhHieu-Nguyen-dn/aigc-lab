/**
 * Cron external-subrequest budget: work units are charged their worst-case fetch count
 * before they start, so a tick never exceeds the Free plan's 50-subrequest cap.
 */
import { SELF, env, fetchMock } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { WorkerContext } from "../src/context.ts";
import { SubrequestBudget } from "../src/lib/subrequest-budget.ts";
import { advanceRunningRuns } from "../src/runs/advance.ts";
import { advanceTranslationJob } from "../src/translation/engine.ts";
import { findRunResult } from "../src/store/runs.ts";
import { api, login } from "./helpers.ts";

const ctx: WorkerContext = { env, db: env.DB, media: env.MEDIA, waitUntil: () => {} };
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

async function makeImageRun(cookie: string): Promise<{ runId: string; modelKey: string }> {
  const project = await (await api("POST", "/api/projects", cookie, { name: "Budget" })).json() as { id: string };
  const task = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "T", kind: "image" })).json() as { id: string };
  await api("PATCH", `/api/tasks/${task.id}`, cookie, { prompt: "a calm product shot" });
  const run = await (await api("POST", `/api/tasks/${task.id}/runs`, cookie, { models: ["qwen-image-3.0"] })).json() as { id: string; results: { modelKey: string }[] };
  return { runId: run.id, modelKey: run.results[0]!.modelKey };
}

function mockGeneration(): void {
  fetchMock.get("https://mock.modelstudio").intercept({ method: "POST", path: "/api/v1/services/aigc/multimodal-generation/generation" })
    .reply(200, { request_id: "req_b", output: { choices: [{ message: { content: [{ image: "https://mock.modelstudio/out.png" }] } }] }, usage: { image_count: 1 } });
  fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/out.png" })
    .reply(200, PNG.buffer, { headers: { "content-type": "image/png" } });
}

describe("SubrequestBudget", () => {
  it("charges up front and refuses units that do not fit", () => {
    const b = new SubrequestBudget(5);
    expect(b.consume(3)).toBe(true);
    expect(b.left).toBe(2);
    expect(b.consume(3)).toBe(false);
    expect(b.left).toBe(2);
    expect(b.consume(2)).toBe(true);
    expect(b.left).toBe(0);
    expect(b.consume(0)).toBe(true);
  });
});

describe("cron budget", () => {
  it("stops scheduling image generations when the budget cannot cover call + downloads", async () => {
    const cookie = await login();
    const a = await makeImageRun(cookie);
    const b = await makeImageRun(cookie);
    mockGeneration(); // exactly one generation's worth of external fetches
    const budget = new SubrequestBudget(3); // one unit costs 2 (call + 1 download)
    await advanceRunningRuns(ctx, budget);
    expect((await findRunResult(ctx, a.runId, a.modelKey))!.result.status).toBe("ok");
    expect((await findRunResult(ctx, b.runId, b.modelKey))!.result.status).toBe("pending");
    expect(budget.left).toBe(1);
    fetchMock.assertNoPendingInterceptors();
  });

  it("charges a ref-heavy video submit for policy + uploads + create, and skips when unaffordable", async () => {
    const cookie = await login();
    const project = await (await api("POST", "/api/projects", cookie, { name: "BudgetV" })).json() as { id: string };
    const task = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "V", kind: "video" })).json() as { id: string };
    await api("PATCH", `/api/tasks/${task.id}`, cookie, { prompt: "animate the product" });
    for (const name of ["a.png", "b.png"]) {
      const form = new FormData();
      form.set("file", new File([PNG], name, { type: "image/png" }));
      const up = await SELF.fetch(`https://example.com/api/tasks/${task.id}/refs`, { method: "POST", headers: { cookie }, body: form });
      expect(up.status).toBe(201);
    }
    // PixVerse images go through OSS temporary upload: 1 policy + 2 uploads + 1 create = 4.
    const started = await (await api("POST", `/api/tasks/${task.id}/runs`, cookie, { models: ["pixverse-v6"] })).json() as { id: string; results: { modelKey: string; status: string }[] };
    expect(started.results[0]!.status).toBe("pending");
    const { id: runId, results } = started;
    const modelKey = results[0]!.modelKey;

    const tooSmall = new SubrequestBudget(3);
    await advanceRunningRuns(ctx, tooSmall);
    expect((await findRunResult(ctx, runId, modelKey))!.result.status).toBe("pending");
    expect(tooSmall.left).toBe(3); // nothing charged, nothing fetched

    fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/api/v1/uploads?action=getPolicy&model=pixverse%2Fpixverse-v6-r2v" })
      .reply(200, { data: { policy: "p", signature: "s", upload_dir: "dir", upload_host: "https://mock.oss/upload", oss_access_key_id: "ak", x_oss_object_acl: "private", x_oss_forbid_overwrite: "true" } });
    for (let i = 0; i < 2; i++) {
      fetchMock.get("https://mock.oss").intercept({ method: "POST", path: "/upload" }).reply(200, {});
    }
    fetchMock.get("https://mock.modelstudio").intercept({ method: "POST", path: "/api/v1/services/aigc/video-generation/video-synthesis" })
      .reply(200, { request_id: "req_v", output: { task_id: "task_b", task_status: "PENDING" } });

    const fits = new SubrequestBudget(4);
    await advanceRunningRuns(ctx, fits);
    const after = await findRunResult(ctx, runId, modelKey);
    expect(after!.result.status).toBe("running");
    expect(after!.result.upstreamTaskId).toBe("task_b");
    expect(fits.left).toBe(0);
    fetchMock.assertNoPendingInterceptors();
  });

  it("translation steps are charged before they run and skipped when unaffordable", async () => {
    const cookie = await login();
    const created = await api("POST", "/api/translations/image", cookie, { imageUrl: "https://example.com/in.png", sourceLanguage: "zh", targetLanguage: "en" });
    expect(created.status).toBe(202);
    const job = await created.json() as { id: string; status: string };
    const budget = new SubrequestBudget(4); // image step costs 5
    const skipped = await advanceTranslationJob(ctx, job.id, { budget });
    expect(skipped.status).toBe("running");
    expect(skipped.result).toBeUndefined();
    expect(budget.left).toBe(4);
  });
});
