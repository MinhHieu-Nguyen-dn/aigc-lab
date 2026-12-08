/**
 * Lease fencing, interrupted-execution recovery, atomic family claims and fair cron order.
 * Upstreams stay mocked (fetchMock + disableNetConnect): recovery must never resubmit.
 */
import { env, fetchMock } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { WorkerContext } from "../src/context.ts";
import { acquireResultLease, claimVideoSubmit, releaseResultLease, saveResult, findRunResult } from "../src/store/runs.ts";
import { advanceRunningRuns } from "../src/runs/advance.ts";
import { api, login } from "./helpers.ts";

const ctx: WorkerContext = { env, db: env.DB, media: env.MEDIA, waitUntil: () => {} };
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const INTERRUPTED = "Interrupted before completion (the request was cut off or the server restarted). Run again to retry.";
const past = () => new Date(Date.now() - 3600_000).toISOString();

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

async function makeRun(cookie: string, kind: "image" | "video", models?: string[]): Promise<{ runId: string; modelKey: string }> {
  const project = await (await api("POST", "/api/projects", cookie, { name: "Leases" })).json() as { id: string };
  const task = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "T", kind })).json() as { id: string };
  await api("PATCH", `/api/tasks/${task.id}`, cookie, { prompt: "a calm product shot" });
  const run = await (await api("POST", `/api/tasks/${task.id}/runs`, cookie, models ? { models } : {})).json() as { id: string; results: { modelKey: string }[] };
  return { runId: run.id, modelKey: run.results[0]!.modelKey };
}

const setStatus = (runId: string, modelKey: string, status: string): Promise<unknown> =>
  env.DB.prepare("UPDATE run_results SET data = json_set(data, '$.status', ?) WHERE run_id = ? AND model_key = ?").bind(status, runId, modelKey).run();

describe("lease fencing", () => {
  it("an expired holder can neither release the new lease nor overwrite its result", async () => {
    const cookie = await login();
    const { runId, modelKey } = await makeRun(cookie, "image", ["qwen-image-3.0"]);
    const oldToken = await acquireResultLease(ctx, runId, modelKey);
    expect(oldToken).toBeTruthy();
    // The old lease expires; a new executor takes over.
    await env.DB.prepare("UPDATE run_results SET lease_until = ? WHERE run_id = ? AND model_key = ?").bind(past(), runId, modelKey).run();
    const newToken = await acquireResultLease(ctx, runId, modelKey);
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(oldToken);

    await releaseResultLease(ctx, runId, modelKey, oldToken!);
    const held = await env.DB.prepare("SELECT lease_until, lease_token FROM run_results WHERE run_id = ? AND model_key = ?").bind(runId, modelKey).first<{ lease_until: string | null; lease_token: string }>();
    expect(held!.lease_until).not.toBeNull();
    expect(held!.lease_token).toBe(newToken);

    const found = await findRunResult(ctx, runId, modelKey);
    const fenced = await saveResult(ctx, runId, { ...found!.result, status: "error", error: "stale holder" }, oldToken!);
    expect(fenced).toBe(false);
    const after = await findRunResult(ctx, runId, modelKey);
    expect(after!.result.status).toBe("pending");

    const committed = await saveResult(ctx, runId, { ...found!.result, status: "running" }, newToken!);
    expect(committed).toBe(true);
    await releaseResultLease(ctx, runId, modelKey, newToken!);
    const freed = await env.DB.prepare("SELECT lease_until FROM run_results WHERE run_id = ? AND model_key = ?").bind(runId, modelKey).first<{ lease_until: string | null }>();
    expect(freed!.lease_until).toBeNull();
  });
});

describe("interrupted-execution recovery", () => {
  it("cron marks a running image without a task id as interrupted, never resubmitting", async () => {
    const cookie = await login();
    const { runId, modelKey } = await makeRun(cookie, "image", ["qwen-image-3.0"]);
    await setStatus(runId, modelKey, "running");
    await env.DB.prepare("UPDATE run_results SET lease_until = ?, last_poll_at = ? WHERE run_id = ? AND model_key = ?").bind(past(), past(), runId, modelKey).run();
    await advanceRunningRuns(ctx); // no fetch intercepts: any upstream call would fail the test
    const found = await findRunResult(ctx, runId, modelKey);
    expect(found!.result.status).toBe("error");
    expect(found!.result.error).toBe(INTERRUPTED);
    const run = await env.DB.prepare("SELECT status FROM runs WHERE id = ?").bind(runId).first<{ status: string }>();
    expect(run!.status).toBe("done");
  });

  it("a client step recovers a stuck pre-submit video result the same way", async () => {
    const cookie = await login();
    const { runId, modelKey } = await makeRun(cookie, "video");
    await setStatus(runId, modelKey, "running");
    await env.DB.prepare("UPDATE run_results SET lease_until = ?, last_poll_at = ? WHERE run_id = ? AND model_key = ?").bind(past(), past(), runId, modelKey).run();
    const stepped = await (await api("POST", `/api/runs/${runId}/step`, cookie)).json() as { results: { modelKey: string; status: string; error?: string }[] };
    const mine = stepped.results.find((r) => r.modelKey === modelKey)!;
    expect(mine.status).toBe("error");
    expect(mine.error).toBe(INTERRUPTED);
  });

  it("a live lease is never stolen: recovery skips results whose lease has not expired", async () => {
    const cookie = await login();
    const { runId, modelKey } = await makeRun(cookie, "image", ["qwen-image-3.0"]);
    await setStatus(runId, modelKey, "running");
    const token = await acquireResultLease(ctx, runId, modelKey, 600_000);
    await advanceRunningRuns(ctx);
    const found = await findRunResult(ctx, runId, modelKey);
    expect(found!.result.status).toBe("running");
    await releaseResultLease(ctx, runId, modelKey, token!);
  });
});

describe("atomic family claim", () => {
  it("refuses the slot when the family is full and takes it when one frees up", async () => {
    const cookie = await login();
    const catalog = await (await api("GET", "/api/video-catalog", cookie)).json() as { models: { key: string; family: string }[] };
    const first = await makeRun(cookie, "video");
    const family = catalog.models.find((m) => m.key === first.modelKey)!.family;
    const familyKeys = catalog.models.filter((m) => m.family === family).map((m) => m.key);
    const limit = 5; // FAMILY_CONCURRENCY is 5 for every family

    const runs = [first];
    for (let i = 1; i < 6; i++) runs.push(await makeRun(cookie, "video", [first.modelKey]));
    for (const r of runs.slice(0, 5)) await setStatus(r.runId, r.modelKey, "running");

    const last = runs[5]!;
    const token = await acquireResultLease(ctx, last.runId, last.modelKey);
    expect(await claimVideoSubmit(ctx, last.runId, last.modelKey, familyKeys, limit, token!)).toBe(false);
    await setStatus(runs[0]!.runId, runs[0]!.modelKey, "ok");
    expect(await claimVideoSubmit(ctx, last.runId, last.modelKey, familyKeys, limit, token!)).toBe(true);
    const claimed = await findRunResult(ctx, last.runId, last.modelKey);
    expect(claimed!.result.status).toBe("running");
    await releaseResultLease(ctx, last.runId, last.modelKey, token!);
  });

  it("two concurrent claims for the last slot: exactly one wins", async () => {
    const cookie = await login();
    const catalog = await (await api("GET", "/api/video-catalog", cookie)).json() as { models: { key: string; family: string }[] };
    const anchor = await makeRun(cookie, "video");
    const family = catalog.models.find((m) => m.key === anchor.modelKey)!.family;
    const familyKeys = catalog.models.filter((m) => m.family === family).map((m) => m.key);
    for (let i = 0; i < 4; i++) {
      const r = await makeRun(cookie, "video", [anchor.modelKey]);
      await setStatus(r.runId, r.modelKey, "running");
    }
    const a = await makeRun(cookie, "video", [anchor.modelKey]);
    const b = await makeRun(cookie, "video", [anchor.modelKey]);
    const ta = await acquireResultLease(ctx, a.runId, a.modelKey);
    const tb = await acquireResultLease(ctx, b.runId, b.modelKey);
    const [wa, wb] = await Promise.all([
      claimVideoSubmit(ctx, a.runId, a.modelKey, familyKeys, 5, ta!),
      claimVideoSubmit(ctx, b.runId, b.modelKey, familyKeys, 5, tb!),
    ]);
    expect(Number(wa) + Number(wb)).toBe(1);
  });
});

describe("fair cron ordering", () => {
  it("advances least-recently-touched runs first, not oldest-created", async () => {
    const cookie = await login();
    const recent = await makeRun(cookie, "image", ["qwen-image-3.0"]); // oldest run, touched recently
    const stale = await makeRun(cookie, "image", ["qwen-image-3.0"]);  // touched long ago
    const fresh = await makeRun(cookie, "image", ["qwen-image-3.0"]);  // never touched
    const old = "2026-01-01T00:00:00.000Z";
    await env.DB.prepare("UPDATE runs SET created_at = ? WHERE id = ?").bind(old, recent.runId).run();
    await env.DB.prepare("UPDATE run_results SET last_poll_at = ? WHERE run_id = ?").bind(new Date(Date.now() - 60_000).toISOString(), recent.runId).run();
    await env.DB.prepare("UPDATE runs SET created_at = ? WHERE id = ?").bind("2026-01-02T00:00:00.000Z", stale.runId).run();
    await env.DB.prepare("UPDATE run_results SET last_poll_at = ? WHERE run_id = ?").bind("2026-01-03T00:00:00.000Z", stale.runId).run();
    // Touch order: stale (Jan 3) < recent (now-60s) < fresh (created now, never polled).
    // The per-tick image cap is 2, so stale and recent advance while fresh waits its turn.
    for (let i = 0; i < 2; i++) {
      fetchMock.get("https://mock.modelstudio").intercept({ method: "POST", path: "/api/v1/services/aigc/multimodal-generation/generation" })
        .reply(200, { request_id: `req_${i}`, output: { choices: [{ message: { content: [{ image: "https://mock.modelstudio/out.png" }] } }] }, usage: { image_count: 1 } });
      fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/out.png" })
        .reply(200, PNG.buffer, { headers: { "content-type": "image/png" } });
    }
    await advanceRunningRuns(ctx);
    expect((await findRunResult(ctx, stale.runId, stale.modelKey))!.result.status).toBe("ok");
    expect((await findRunResult(ctx, recent.runId, recent.modelKey))!.result.status).toBe("ok");
    expect((await findRunResult(ctx, fresh.runId, fresh.modelKey))!.result.status).toBe("pending");
  });
});
