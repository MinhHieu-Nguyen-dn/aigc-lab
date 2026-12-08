/** API tests: nothing is resubmitted once a backing-off video run is deleted or the server stops. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHarness, setupTask, type Harness } from "./helpers/test-harness.ts";

/** Long enough to act while the submit is still waiting, short enough to outwait in a test. */
const BACKOFF_MS = 300;

let h: Harness;
let pid: string;

beforeAll(async () => {
  h = await createHarness({ submitRetryBaseMs: BACKOFF_MS });
  ({ pid } = await setupTask(h));
});
afterAll(async () => {
  await h.close();
});

/** Starts a one-model run whose first create call is throttled; resolves while it backs off. */
async function startThrottledRun(): Promise<{ tid: string; runId: string }> {
  h.mock.video.videoRequests.length = 0;
  h.mock.video.submitFailures = [429];
  const tid = (await h.api("POST", `/api/projects/${pid}/tasks`, { name: "T", kind: "video" })).data.id;
  await h.api("PATCH", `/api/tasks/${tid}`, { prompt: "x", models: ["wan3.0-video"] });
  const runId = (await h.api("POST", `/api/tasks/${tid}/runs`, {})).data.id;
  const deadline = Date.now() + 5000;
  while (h.mock.video.videoRequests[0]?.status !== 429 && Date.now() < deadline) await Bun.sleep(5);
  expect(h.mock.video.videoRequests.map((r) => r.status)).toEqual([429]);
  return { tid, runId };
}

test("deleting the task during the backoff cancels the resubmit", async () => {
  const { tid } = await startThrottledRun();
  expect((await h.api("DELETE", `/api/tasks/${tid}`)).status).toBeLessThan(300);
  await Bun.sleep(BACKOFF_MS * 2);
  expect(h.mock.video.videoRequests).toHaveLength(1);
});

test("stopping the server during the backoff cancels the resubmit and marks the result interrupted", async () => {
  const { runId } = await startThrottledRun();
  await h.restart();
  await Bun.sleep(BACKOFF_MS * 2);
  expect(h.mock.video.videoRequests).toHaveLength(1);
  const run = (await h.api("GET", `/api/runs/${runId}`)).data;
  expect(run.results[0]).toMatchObject({ status: "error", error: "Interrupted: the server stopped before this model finished" });
});
