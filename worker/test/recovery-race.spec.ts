/**
 * Cron recovery must never clobber a result a client step finished after the cron snapshot:
 * the recovery branch re-reads under the lease and the interrupted write is a content CAS on
 * status + upstream task id + lease token. Upstreams stay mocked; no paid call is ever made.
 */
import { env, fetchMock } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { WorkerContext } from "../src/context.ts";
import { acquireResultLease, findRunResult, markResultInterrupted, releaseResultLease } from "../src/store/runs.ts";
import { advanceRunningRuns } from "../src/runs/advance.ts";
import { executeVideoResult } from "../src/runs/video-step.ts";
import { api, login } from "./helpers.ts";

const ctx: WorkerContext = { env, db: env.DB, media: env.MEDIA, waitUntil: () => {} };
const past = () => new Date(Date.now() - 3600_000).toISOString();
const SYNTHESIS = "/api/v1/services/aigc/video-generation/video-synthesis";

beforeAll(() => { fetchMock.activate(); fetchMock.disableNetConnect(); });

async function makeVideoRun(cookie: string, models: string[]): Promise<{ runId: string; keys: string[] }> {
  const project = await (await api("POST", "/api/projects", cookie, { name: "RecoveryRace" })).json() as { id: string };
  const task = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "T", kind: "video" })).json() as { id: string };
  await api("PATCH", `/api/tasks/${task.id}`, cookie, { prompt: "animate the product" });
  const run = await (await api("POST", `/api/tasks/${task.id}/runs`, cookie, { models })).json() as { id: string; results: { modelKey: string }[] };
  return { runId: run.id, keys: run.results.map((r) => r.modelKey) };
}

const dataOf = (runId: string, key: string) =>
  env.DB.prepare("SELECT data FROM run_results WHERE run_id = ? AND model_key = ?").bind(runId, key).first<{ data: string }>();

async function waitUntilRunning(runId: string, key: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    const row = await dataOf(runId, key);
    if (row && JSON.parse(row.data).status === "running") return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("result never reached running");
}

describe("cron recovery race", () => {
  it("a task id persisted by a client step after the cron snapshot survives recovery", async () => {
    const cookie = await login();
    const { runId, keys } = await makeVideoRun(cookie, ["wan3.0-video", "wan3.0-video-prime"]);
    const [keyA, keyB] = keys;
    // A: submitted video, poll due. B: pending — a client step will submit it.
    await env.DB.prepare(
      "UPDATE run_results SET data = json_set(data, '$.status', 'running', '$.upstreamTaskId', 'task_cron', '$.submittedAt', ?), last_poll_at = ? WHERE run_id = ? AND model_key = ?")
      .bind(new Date().toISOString(), past(), runId, keyA!).run();

    // Client submit of B: the upstream reply is delayed so B is still running-without-task-id
    // when cron takes its snapshot, and finishes long before cron's delayed poll of A ends.
    fetchMock.get("https://mock.modelstudio").intercept({ method: "POST", path: SYNTHESIS })
      .reply(200, { request_id: "req_client", output: { task_id: "task_client", task_status: "PENDING" } }).delay(150);
    const clientToken = await acquireResultLease(ctx, runId, keyB!, 660_000);
    const clientWork = (async () => {
      try { await executeVideoResult(ctx, runId, keyB!, clientToken!); }
      finally { await releaseResultLease(ctx, runId, keyB!, clientToken!); }
    })();
    await waitUntilRunning(runId, keyB!); // claim persisted running; the submit fetch is in flight

    // Cron snapshots both rows, then spends a second polling A while the client finishes B
    // and releases its lease. The recovery branch must re-read and leave B intact.
    fetchMock.get("https://mock.modelstudio").intercept({ method: "GET", path: "/api/v1/tasks/task_cron" })
      .reply(200, { request_id: "req_poll", output: { task_status: "RUNNING" } }).delay(1000);
    await advanceRunningRuns(ctx);
    await clientWork;

    const foundB = await findRunResult(ctx, runId, keyB!);
    expect(foundB!.result.status).toBe("running");
    expect(foundB!.result.upstreamTaskId).toBe("task_client"); // never erased / clobbered
    const foundA = await findRunResult(ctx, runId, keyA!);
    expect(foundA!.result.upstreamTaskId).toBe("task_cron");
    fetchMock.assertNoPendingInterceptors();
  });

  it("the interrupted write is a content CAS: finished or task-id rows are never clobbered", async () => {
    const cookie = await login();
    const { runId, keys } = await makeVideoRun(cookie, ["wan3.0-video"]);
    const key = keys[0]!;
    const stale = { ...(await findRunResult(ctx, runId, key))!.result, status: "running" as const };
    const token = await acquireResultLease(ctx, runId, key);
    // Row reached ok while the caller held a stale running snapshot.
    await env.DB.prepare("UPDATE run_results SET data = json_set(data, '$.status', 'ok') WHERE run_id = ? AND model_key = ?").bind(runId, key).run();
    expect(await markResultInterrupted(ctx, runId, stale, token!)).toBe(false);
    expect((await findRunResult(ctx, runId, key))!.result.status).toBe("ok");
    // Row gained a paid task id while the caller held a stale no-task-id snapshot.
    await env.DB.prepare("UPDATE run_results SET data = json_set(data, '$.status', 'running', '$.upstreamTaskId', 'task_paid') WHERE run_id = ? AND model_key = ?").bind(runId, key).run();
    expect(await markResultInterrupted(ctx, runId, stale, token!)).toBe(false);
    const after = await findRunResult(ctx, runId, key);
    expect(after!.result.status).toBe("running");
    expect(after!.result.upstreamTaskId).toBe("task_paid");
    // A genuinely dead running row without a task id is still recovered.
    await env.DB.prepare("UPDATE run_results SET data = json_remove(json_set(data, '$.status', 'running'), '$.upstreamTaskId') WHERE run_id = ? AND model_key = ?").bind(runId, key).run();
    expect(await markResultInterrupted(ctx, runId, stale, token!)).toBe(true);
    expect((await findRunResult(ctx, runId, key))!.result.status).toBe("error");
    await releaseResultLease(ctx, runId, key, token!);
  });
});
