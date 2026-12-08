/**
 * Video-translation recovery mirrors the runs pattern: lease first, re-read under the lease,
 * one atomic first-submit claim, and an interrupted content CAS. A cut-off submit is never
 * resubmitted (no duplicate paid call) and never stays stuck (cron recovers it without a
 * client). Aidge stays mocked; no paid call is ever made.
 */
import { env, fetchMock } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { WorkerContext } from "../src/context.ts";
import { findTranslationJob } from "../src/store/translations.ts";
import { acquireJobLease, markTranslationJobInterrupted, releaseJobLease } from "../src/store/translation-leases.ts";
import { advanceTranslationJob } from "../src/translation/engine.ts";
import { pollDueTranslationJobs } from "../src/translation/poller.ts";
import { api, login } from "./helpers.ts";

const ctx: WorkerContext = { env, db: env.DB, media: env.MEDIA, waitUntil: () => {} };
const ORIGIN = "https://mock.aidge";
const RPC_PATH = "/?Format=JSON";
const VIDEO_BODY = { videoUrl: "https://example.com/in.mp4", capabilities: ["speech"], sourceLanguage: "zh", targetLanguage: "en" };
const envelope = (data: unknown) => ({ RequestId: crypto.randomUUID(), Code: "Success", Message: "success", Success: true, Data: data });
const mockRpc = (data: unknown) => fetchMock.get(ORIGIN).intercept({ method: "POST", path: RPC_PATH }).reply(200, envelope(data));
const job = (id: string) => findTranslationJob(ctx, id);

beforeAll(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });
afterEach(() => { fetchMock.assertNoPendingInterceptors(); });

async function makeVideoJob(cookie: string): Promise<string> {
  const res = await api("POST", "/api/translations/video", cookie, VIDEO_BODY);
  expect(res.status).toBe(202);
  return ((await res.json()) as { id: string }).id;
}

/** Simulate a submitter cut off mid-attempt: the claim recorded last_poll_at, no TaskId, lease expired. */
const cutoff = (id: string) => env.DB.prepare("UPDATE translation_jobs SET last_poll_at = ?, lease_until = ? WHERE id = ?")
  .bind(new Date(Date.now() - 60_000).toISOString(), new Date(Date.now() - 3600_000).toISOString(), id).run();

describe("video-translation interrupted recovery", () => {
  it("cron recovers a cut-off pre-submit job as interrupted without any upstream call", async () => {
    const cookie = await login();
    const id = await makeVideoJob(cookie);
    await cutoff(id);
    // No interceptors registered: any resubmit would hit disableNetConnect and surface as
    // InternalError, so an Interrupted verdict proves the paid call was never repeated.
    const visited = await pollDueTranslationJobs(ctx, 5, { downloads: true });
    expect(visited).toBe(1);
    const after = await job(id);
    expect(after!.status).toBe("error");
    expect(after!.error!.code).toBe("Interrupted");
    expect(after!.upstreamTaskId).toBeUndefined();
  });

  it("a client step on a cut-off job never resubmits the paid task", async () => {
    const cookie = await login();
    const id = await makeVideoJob(cookie);
    await cutoff(id);
    const res = await api("POST", `/api/translations/${id}/step`, cookie);
    expect(res.status).toBe(200);
    const after = (await res.json()) as { status: string; error: { code: string } };
    expect(after.status).toBe("error");
    expect(after.error.code).toBe("Interrupted");
  });

  it("a fresh job is submitted exactly once; the next step polls instead of resubmitting", async () => {
    const cookie = await login();
    const id = await makeVideoJob(cookie);
    mockRpc({ TaskId: "task-one" });
    const first = await advanceTranslationJob(ctx, id);
    expect(first.status).toBe("running");
    expect(first.upstreamTaskId).toBe("task-one");
    mockRpc({ Status: "IN_PROGRESS" });
    const second = await advanceTranslationJob(ctx, id);
    expect(second.status).toBe("running");
    expect(second.upstreamTaskId).toBe("task-one"); // polled, not resubmitted
  });

  it("cron submits a fresh video job no client has stepped, so nothing stays stuck", async () => {
    const cookie = await login();
    const id = await makeVideoJob(cookie);
    mockRpc({ TaskId: "task-cron" });
    const visited = await pollDueTranslationJobs(ctx, 5, { downloads: true });
    expect(visited).toBe(1);
    const after = await job(id);
    expect(after!.status).toBe("running");
    expect(after!.upstreamTaskId).toBe("task-cron");
  });

  it("two concurrent steps on a fresh job make exactly one paid submit", async () => {
    const cookie = await login();
    const id = await makeVideoJob(cookie);
    // Delay the submit so the second executor's lease attempt lands while the first holds it.
    fetchMock.get(ORIGIN).intercept({ method: "POST", path: RPC_PATH }).reply(200, envelope({ TaskId: "task-race" })).delay(50);
    const [a, b] = await Promise.all([advanceTranslationJob(ctx, id), advanceTranslationJob(ctx, id)]);
    expect([a.status, b.status]).toEqual(["running", "running"]);
    const after = await job(id);
    expect(after!.upstreamTaskId).toBe("task-race"); // one submit, one task id
  });

  it("a task id persisted after the due-list read survives cron (re-read under the lease)", async () => {
    const cookie = await login();
    const id = await makeVideoJob(cookie);
    await cutoff(id); // due for recovery: stale poll, expired lease, no TaskId
    // A late submit completion persists the paid task id before cron acquires the lease.
    await env.DB.prepare("UPDATE translation_jobs SET upstream_task_id = 'task-late' WHERE id = ?").bind(id).run();
    mockRpc({ Status: "IN_PROGRESS" });
    await pollDueTranslationJobs(ctx, 5, { downloads: true });
    const after = await job(id);
    expect(after!.status).toBe("running");
    expect(after!.upstreamTaskId).toBe("task-late"); // polled, never marked interrupted
  });

  it("the interrupted marker is a content CAS: a job with a task id is never clobbered", async () => {
    const cookie = await login();
    const id = await makeVideoJob(cookie);
    const token = await acquireJobLease(ctx, id);
    await env.DB.prepare("UPDATE translation_jobs SET upstream_task_id = 'task-paid' WHERE id = ?").bind(id).run();
    expect(await markTranslationJobInterrupted(ctx, id, token!)).toBe(false);
    expect((await job(id))!.status).toBe("running");
    await env.DB.prepare("UPDATE translation_jobs SET upstream_task_id = NULL WHERE id = ?").bind(id).run();
    expect(await markTranslationJobInterrupted(ctx, id, token!)).toBe(true);
    expect((await job(id))!.error!.code).toBe("Interrupted");
    await releaseJobLease(ctx, id, token!);
  });
});
