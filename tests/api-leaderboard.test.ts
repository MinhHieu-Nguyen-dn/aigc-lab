/** API tests: GET /api/leaderboard aggregates per model for image vs video runs, scopes, sorting and validation. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DEFAULT_VIDEO_CATALOG } from "../src/server/video-catalog-defaults.ts";
import { createHarness, setupTask, type Harness } from "./helpers/test-harness.ts";

let h: Harness;
let pid: string;
let imageTid: string;
let videoTid: string;
let otherPid: string;

async function run(tid: string, models?: string[]) {
  const post = await h.api("POST", `/api/tasks/${tid}/runs`, models ? { models } : {});
  expect(post.status).toBe(202);
  return h.waitForRun(post.data.id);
}

const rate = (rid: string, key: string, idx: number, rating: string) =>
  h.api("PUT", `/api/runs/${rid}/results/${key}/images/${idx}/rating`, { rating });

beforeAll(async () => {
  h = await createHarness();
  ({ pid, tid: imageTid } = await setupTask(h));
  await h.api("PATCH", `/api/tasks/${imageTid}`, { prompt: "a red fox", n: 2, models: ["qwen-image-3.0", "qwen-image-2.1-pro"] });
  const r1 = await run(imageTid);
  // 3.0: 2 likes; 2.1-pro: 1 like + 1 dislike -> 3.0 ranks first.
  await rate(r1.id, "qwen-image-3.0", 0, "like");
  await rate(r1.id, "qwen-image-3.0", 1, "like");
  await rate(r1.id, "qwen-image-2.1-pro", 0, "like");
  await rate(r1.id, "qwen-image-2.1-pro", 1, "dislike");

  const video = await h.api("POST", `/api/projects/${pid}/tasks`, { name: "V", kind: "video" });
  videoTid = video.data.id;
  // A test-only model the mock rejects, so the board has a failing entry.
  const missing = { ...DEFAULT_VIDEO_CATALOG.models[0]!, key: "wan-missing", label: "Wan missing", modes: { t2v: "wan-missing" } };
  await h.api("PUT", "/api/video-catalog", { models: [...DEFAULT_VIDEO_CATALOG.models, missing] });
  await h.api("PATCH", `/api/tasks/${videoTid}`, { prompt: "a fox", models: ["wan3.0-video", "wan-missing", "vidu-q2-pro-fast"] });
  const v1 = await run(videoTid);
  await rate(v1.id, "wan3.0-video", 0, "dislike");

  otherPid = (await h.api("POST", "/api/projects", { name: "Other" })).data.id;
});
afterAll(async () => {
  await h.close();
});

describe("leaderboard", () => {
  test("image leaderboard: counts, like rate, latency, sorting", async () => {
    const res = await h.api("GET", "/api/leaderboard");
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ kind: "image", scope: "all" });
    expect(res.data.models.map((m: any) => m.modelKey)).toEqual(["qwen-image-3.0", "qwen-image-2.1-pro"]);
    const [top, second] = res.data.models;
    expect(top).toMatchObject({ results: 1, ok: 1, errors: 0, failureRate: 0, rated: 2, likes: 2, dislikes: 0, likeRate: 1 });
    expect(second).toMatchObject({ rated: 2, likes: 1, dislikes: 1, likeRate: 0.5 });
    expect(typeof top.avgLatencyMs).toBe("number");
    expect(typeof top.label).toBe("string");
  });

  test("video leaderboard: failures counted, skipped excluded, null like rate sorts last", async () => {
    const res = await h.api("GET", "/api/leaderboard?kind=video");
    expect(res.status).toBe(200);
    const byKey = Object.fromEntries(res.data.models.map((m: any) => [m.modelKey, m]));
    expect(byKey["vidu-q2-pro-fast"]).toBeUndefined();
    expect(byKey["wan3.0-video"]).toMatchObject({ results: 1, ok: 1, errors: 0, likeRate: 0, dislikes: 1, avgCost: 0.5 });
    expect(byKey["wan-missing"]).toMatchObject({ results: 1, ok: 0, errors: 1, failureRate: 1, likeRate: null, avgLatencyMs: null, avgCost: null });
    expect(res.data.models.at(-1).modelKey).toBe("wan-missing");
    // Image models never appear in the video board.
    expect(byKey["qwen-image-3.0"]).toBeUndefined();
  });

  test("project and task scopes filter runs", async () => {
    expect((await h.api("GET", `/api/leaderboard?scope=project&id=${pid}`)).data.models).toHaveLength(2);
    expect((await h.api("GET", `/api/leaderboard?scope=project&id=${otherPid}`)).data.models).toEqual([]);
    const task = await h.api("GET", `/api/leaderboard?kind=video&scope=task&id=${videoTid}`);
    expect(task.data).toMatchObject({ kind: "video", scope: "task", id: videoTid });
    expect(task.data.models).toHaveLength(2);
    expect((await h.api("GET", `/api/leaderboard?kind=video&scope=task&id=${imageTid}`)).data.models).toEqual([]);
  });

  test("validation: bad kind/scope or missing id -> 400, unknown id -> 404", async () => {
    expect((await h.api("GET", "/api/leaderboard?kind=audio")).status).toBe(400);
    expect((await h.api("GET", "/api/leaderboard?scope=world")).status).toBe(400);
    expect((await h.api("GET", "/api/leaderboard?scope=task")).status).toBe(400);
    expect((await h.api("GET", "/api/leaderboard?scope=project&id=nope")).status).toBe(404);
    expect((await h.api("GET", "/api/leaderboard?scope=task&id=nope")).status).toBe(404);
  });
});
