/**
 * Ratings, history filters, history ZIP and leaderboard on the real workerd runtime.
 * The routes are exercised through their own Router + WorkerContext (the controller wires
 * index.ts); the password gate is smoke-tested through SELF via the shared helpers.
 */
import { env, SELF } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Router } from "../../src/server/router.ts";
import type { WorkerContext } from "../src/context.ts";
import { registerRatingsHistoryRoutes } from "../src/routes/ratings-history.ts";
import { assetKey } from "../src/lib/r2.ts";
import { login } from "./helpers.ts";

const ctx: WorkerContext = { env, db: env.DB, media: env.MEDIA, waitUntil: () => {} };
const router = new Router<WorkerContext>();
registerRatingsHistoryRoutes(router);

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const req = new Request(`https://example.com${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await router.handle(req, new URL(req.url).pathname, ctx);
  if (!res) throw new Error(`no route matched: ${method} ${path}`);
  return res;
}

const jsonOf = async <T>(res: Response): Promise<T> => {
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

// --- seed helpers (mirror worker/migrations/0001_init.sql) ------------------

const img = (pid: string, tid: string, runId: string, modelKey: string, n: number) =>
  `/files/projects/${pid}/tasks/${tid}/runs/${runId}/${modelKey}-${n}.png`;

const result = (modelKey: string, label: string, status: string, urls: string[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    modelKey, label, apiModel: `api-${modelKey}`, status,
    images: urls.map((url) => ({ url, width: 64, height: 64, bytes: 8 })),
    omittedParams: [], payload: null, ...extra,
  });

const inputs = (promptExtend: boolean, mode?: string) =>
  JSON.stringify({
    prompt: "p", compiledText: "p", negativePrompt: "", size: "1024*1024", n: 1, seed: null,
    promptExtend, refs: [], ...(mode ? { mode, videoParams: {} } : {}),
  });

const projectStmt = (id: string, name: string) =>
  env.DB.prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)").bind(id, name, "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
const taskStmt = (id: string, projectId: string, name: string) =>
  env.DB.prepare("INSERT INTO tasks (id, project_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").bind(id, projectId, name, "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
const runStmt = (id: string, taskId: string, createdAt: string, inputsJson: string) =>
  env.DB.prepare("INSERT INTO runs (id, task_id, created_at, status, inputs) VALUES (?, ?, ?, 'done', ?)").bind(id, taskId, createdAt, inputsJson);
const resultStmt = (runId: string, modelKey: string, idx: number, data: string) =>
  env.DB.prepare("INSERT INTO run_results (run_id, model_key, idx, data) VALUES (?, ?, ?, ?)").bind(runId, modelKey, idx, data);
const ratingStmt = (runId: string, modelKey: string, idx: number, rating: "like" | "dislike") =>
  env.DB.prepare("INSERT INTO image_ratings (run_id, model_key, img_idx, rating, updated_at) VALUES (?, ?, ?, ?, ?)").bind(runId, modelKey, idx, rating, "2026-12-05T00:00:00.000Z");

// --- rating PUT (own fixture, cleaned up so the counts below stay exact) ----

describe("image rating PUT", () => {
  beforeAll(async () => {
    await env.DB.batch([
      projectStmt("pR", "Ratings"),
      taskStmt("tR", "pR", "Solo"),
      runStmt("rR", "tR", "2026-12-01T00:00:00.000Z", inputs(false)),
      resultStmt("rR", "mX", 0, result("mX", "Model X", "ok", [img("pR", "tR", "rR", "mX", 1)])),
    ]);
  });
  afterAll(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM image_ratings WHERE run_id = 'rR'"),
      env.DB.prepare("DELETE FROM run_results WHERE run_id = 'rR'"),
      env.DB.prepare("DELETE FROM runs WHERE id = 'rR'"),
      env.DB.prepare("DELETE FROM tasks WHERE id = 'tR'"),
      env.DB.prepare("DELETE FROM projects WHERE id = 'pR'"),
    ]);
  });

  it("sets, updates and clears a rating", async () => {
    const put = await call("PUT", "/api/runs/rR/results/mX/images/0/rating", { rating: "like" });
    expect(await jsonOf(put)).toEqual({ runId: "rR", modelKey: "mX", imageIndex: 0, rating: "like" });
    const row = await env.DB.prepare("SELECT rating FROM image_ratings WHERE run_id = 'rR' AND model_key = 'mX' AND img_idx = 0").first<{ rating: string }>();
    expect(row?.rating).toBe("like");

    const upd = await call("PUT", "/api/runs/rR/results/mX/images/0/rating", { rating: "dislike" });
    expect((await jsonOf<{ rating: string }>(upd)).rating).toBe("dislike");

    const clear = await call("PUT", "/api/runs/rR/results/mX/images/0/rating", { rating: null });
    expect((await jsonOf<{ rating: null }>(clear)).rating).toBeNull();
    const gone = await env.DB.prepare("SELECT 1 FROM image_ratings WHERE run_id = 'rR'").first();
    expect(gone).toBeNull();
  });

  it("rejects bad indexes, bodies and unknown runs", async () => {
    expect((await call("PUT", "/api/runs/rR/results/mX/images/abc/rating", { rating: "like" })).status).toBe(404);
    expect((await call("PUT", "/api/runs/rR/results/mX/images/9/rating", { rating: "like" })).status).toBe(404);
    expect((await call("PUT", "/api/runs/nope/results/mX/images/0/rating", { rating: "like" })).status).toBe(404);
    expect((await call("PUT", "/api/runs/rR/results/mX/images/0/rating", {})).status).toBe(400);
    expect((await call("PUT", "/api/runs/rR/results/mX/images/0/rating", { rating: "meh" })).status).toBe(400);
  });

  it("still gates the API through SELF", async () => {
    expect((await SELF.fetch("https://example.com/api/history")).status).toBe(401);
    const cookie = await login();
    expect(cookie).toMatch(/^aigc_auth=/);
  });
});

// --- shared history/leaderboard fixture -------------------------------------

interface HistoryImageJson { runId: string; modelKey: string; imageIndex: number; image: { url: string; rating?: string } }
interface ModelSummaryJson { modelKey: string; label: string; images: number; likes: number; dislikes: number; unrated: number; promptExtend: { on: { images: number; likes: number; dislikes: number; unrated: number }; off: { images: number; likes: number; dislikes: number; unrated: number } } }
interface HistoryJson {
  images: HistoryImageJson[];
  models: ModelSummaryJson[];
  projects: Array<{ id: string; name: string }>;
  tasks: Array<{ id: string; name: string; projectId: string; projectName: string }>;
}
interface LeaderboardRowJson { modelKey: string; label: string; results: number; ok: number; errors: number; failureRate: number; rated: number; likes: number; dislikes: number; likeRate: number | null; avgLatencyMs: number | null; avgCost: number | null }
interface LeaderboardJson { kind: string; scope: string; id?: string; models: LeaderboardRowJson[] }

beforeAll(async () => {
  await env.DB.batch([
    projectStmt("pH_a", "Alpha"),
    projectStmt("pH_b", "Beta"),
    taskStmt("tH_a1", "pH_a", "Cats"),
    taskStmt("tH_b1", "pH_b", "Dogs"),
    // Newest last: rH_3 > rH_2 > rH_1 by created_at.
    runStmt("rH_1", "tH_a1", "2026-12-01T00:00:00.000Z", inputs(true)),
    resultStmt("rH_1", "mA", 0, result("mA", "Model A", "ok", [img("pH_a", "tH_a1", "rH_1", "mA", 1), img("pH_a", "tH_a1", "rH_1", "mA", 2)], { latencyMs: 1000, estCost: 0.01 })),
    resultStmt("rH_1", "mB", 1, result("mB", "Model B", "ok", [img("pH_a", "tH_a1", "rH_1", "mB", 1)], { latencyMs: 3000, estCost: 0.03 })),
    runStmt("rH_2", "tH_a1", "2026-12-02T00:00:00.000Z", inputs(false)),
    resultStmt("rH_2", "mA", 0, result("mA", "Model A", "ok", [img("pH_a", "tH_a1", "rH_2", "mA", 1)], { latencyMs: 2000, estCost: 0.02 })),
    resultStmt("rH_2", "mB", 1, result("mB", "Model B", "error", [], { error: "boom" })),
    runStmt("rH_3", "tH_b1", "2026-12-03T00:00:00.000Z", inputs(false)),
    resultStmt("rH_3", "mA", 0, result("mA", "Model A", "ok", [img("pH_b", "tH_b1", "rH_3", "mA", 1)], { latencyMs: 4000, estCost: 0.04 })),
    resultStmt("rH_3", "mC", 1, result("mC", "Model C", "skipped", [])),
    // A video run on the same task: excluded from image history/leaderboard.
    runStmt("rH_v", "tH_b1", "2026-12-04T00:00:00.000Z", inputs(false, "t2v")),
    resultStmt("rH_v", "mV", 0, JSON.stringify({ modelKey: "mV", label: "Video V", apiModel: "api-mV", status: "ok", images: [], videos: [{ url: img("pH_b", "tH_b1", "rH_v", "mV", 1), bytes: 8 }], omittedParams: [], payload: null, latencyMs: 5000, estCost: 0.5 })),
    resultStmt("rH_v", "mW", 1, result("mW", "Video W", "error", [], { error: "boom" })),
    ratingStmt("rH_1", "mA", 0, "like"),
    ratingStmt("rH_1", "mA", 1, "dislike"),
    ratingStmt("rH_2", "mA", 0, "like"),
    ratingStmt("rH_3", "mA", 0, "dislike"),
    ratingStmt("rH_v", "mV", 0, "like"),
  ]);
});

describe("history list", () => {
  it("returns every image with summaries, projects and tasks", async () => {
    const body = await jsonOf<HistoryJson>(await call("GET", "/api/history"));
    expect(body.images.map((i) => `${i.runId}/${i.modelKey}#${i.imageIndex}`)).toEqual([
      "rH_3/mA#0", "rH_2/mA#0", "rH_1/mA#0", "rH_1/mA#1", "rH_1/mB#0",
    ]);
    expect(body.images[0]!.image.rating).toBe("dislike");
    expect(body.images[4]!.image.rating).toBeUndefined();

    const mA = body.models.find((m) => m.modelKey === "mA")!;
    expect(mA).toMatchObject({ label: "Model A", images: 4, likes: 2, dislikes: 2, unrated: 0 });
    expect(mA.promptExtend.on).toEqual({ images: 2, likes: 1, dislikes: 1, unrated: 0 });
    expect(mA.promptExtend.off).toEqual({ images: 2, likes: 1, dislikes: 1, unrated: 0 });
    const mB = body.models.find((m) => m.modelKey === "mB")!;
    expect(mB).toMatchObject({ images: 1, likes: 0, dislikes: 0, unrated: 1 });
    expect(body.models.map((m) => m.modelKey)).toEqual(["mA", "mB"]); // skipped/error-only and video models absent

    expect(body.projects).toEqual([{ id: "pH_a", name: "Alpha" }, { id: "pH_b", name: "Beta" }]);
    expect(body.tasks).toEqual([
      { id: "tH_a1", name: "Cats", projectId: "pH_a", projectName: "Alpha" },
      { id: "tH_b1", name: "Dogs", projectId: "pH_b", projectName: "Beta" },
    ]);
  });

  it("narrows by project and task while keeping the full project list", async () => {
    const byProject = await jsonOf<HistoryJson>(await call("GET", "/api/history?projectId=pH_a"));
    expect(byProject.images).toHaveLength(4);
    expect(byProject.tasks.map((t) => t.id)).toEqual(["tH_a1"]);
    expect(byProject.projects).toHaveLength(2);
    expect(byProject.models.find((m) => m.modelKey === "mA")).toMatchObject({ images: 3, likes: 2, dislikes: 1, unrated: 0 });

    const byTask = await jsonOf<HistoryJson>(await call("GET", "/api/history?taskId=tH_b1"));
    expect(byTask.images.map((i) => i.runId)).toEqual(["rH_3"]);

    const multi = await jsonOf<HistoryJson>(await call("GET", "/api/history?projectId=pH_a&projectId=pH_b&taskId=tH_a1"));
    expect(multi.images).toHaveLength(4);
  });

  it("narrows images by model, rating and promptExtend without narrowing summaries", async () => {
    const byModel = await jsonOf<HistoryJson>(await call("GET", "/api/history?model=mB"));
    expect(byModel.images.map((i) => i.modelKey)).toEqual(["mB"]);
    expect(byModel.models.find((m) => m.modelKey === "mA")!.images).toBe(4);

    const likes = await jsonOf<HistoryJson>(await call("GET", "/api/history?rating=like"));
    expect(likes.images.map((i) => `${i.runId}#${i.imageIndex}`)).toEqual(["rH_2#0", "rH_1#0"]);
    const unrated = await jsonOf<HistoryJson>(await call("GET", "/api/history?rating=unrated"));
    expect(unrated.images.map((i) => i.modelKey)).toEqual(["mB"]);

    const on = await jsonOf<HistoryJson>(await call("GET", "/api/history?promptExtend=true"));
    expect(on.images.every((i) => i.runId === "rH_1")).toBe(true);
    expect(on.images).toHaveLength(3);
    const off = await jsonOf<HistoryJson>(await call("GET", "/api/history?promptExtend=false"));
    expect(off.images).toHaveLength(2);
  });

  it("rejects malformed filters", async () => {
    expect((await call("GET", "/api/history?rating=meh")).status).toBe(400);
    expect((await call("GET", "/api/history?promptExtend=maybe")).status).toBe(400);
  });
});

describe("leaderboard", () => {
  it("computes image math over all runs", async () => {
    const body = await jsonOf<LeaderboardJson>(await call("GET", "/api/leaderboard"));
    expect(body.kind).toBe("image");
    expect(body.scope).toBe("all");
    expect("id" in body).toBe(false);
    expect(body.models.map((m) => m.modelKey)).toEqual(["mA", "mB"]); // likeRate desc, null last; skipped mC absent
    expect(body.models[0]).toEqual({
      modelKey: "mA", label: "Model A", results: 3, ok: 3, errors: 0, failureRate: 0,
      rated: 4, likes: 2, dislikes: 2, likeRate: 0.5, avgLatencyMs: 2333, avgCost: 0.023333,
    });
    expect(body.models[1]).toEqual({
      modelKey: "mB", label: "Model B", results: 2, ok: 1, errors: 1, failureRate: 0.5,
      rated: 0, likes: 0, dislikes: 0, likeRate: null, avgLatencyMs: 3000, avgCost: 0.03,
    });
  });

  it("scopes to a project and a task", async () => {
    const project = await jsonOf<LeaderboardJson>(await call("GET", "/api/leaderboard?scope=project&id=pH_a"));
    expect(project.id).toBe("pH_a");
    expect(project.models[0]).toMatchObject({ modelKey: "mA", results: 2, likeRate: 2 / 3, avgLatencyMs: 1500, avgCost: 0.015 });
    expect(project.models[1]).toMatchObject({ modelKey: "mB", failureRate: 0.5 });

    const task = await jsonOf<LeaderboardJson>(await call("GET", "/api/leaderboard?scope=task&id=tH_b1"));
    expect(task.models.map((m) => m.modelKey)).toEqual(["mA"]); // video run on the same task excluded
    expect(task.models[0]).toMatchObject({ results: 1, likeRate: 0, avgLatencyMs: 4000, avgCost: 0.04 });
  });

  it("computes video math from runs with a mode", async () => {
    const body = await jsonOf<LeaderboardJson>(await call("GET", "/api/leaderboard?kind=video"));
    expect(body.kind).toBe("video");
    expect(body.models.map((m) => m.modelKey)).toEqual(["mV", "mW"]);
    expect(body.models[0]).toEqual({
      modelKey: "mV", label: "Video V", results: 1, ok: 1, errors: 0, failureRate: 0,
      rated: 1, likes: 1, dislikes: 0, likeRate: 1, avgLatencyMs: 5000, avgCost: 0.5,
    });
    expect(body.models[1]).toMatchObject({ modelKey: "mW", failureRate: 1, likeRate: null, avgLatencyMs: null, avgCost: null });
  });

  it("404s unknown scope ids and 400s bad queries", async () => {
    expect((await call("GET", "/api/leaderboard?scope=project&id=nope")).status).toBe(404);
    expect((await call("GET", "/api/leaderboard?scope=task&id=nope")).status).toBe(404);
    expect((await call("GET", "/api/leaderboard?kind=audio")).status).toBe(400);
    expect((await call("GET", "/api/leaderboard?scope=galaxy")).status).toBe(400);
    expect((await call("GET", "/api/leaderboard?scope=project")).status).toBe(400);
  });
});

describe("history ZIP download", () => {
  const bytes1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const bytes2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 6, 7, 8, 9]);

  beforeAll(async () => {
    // Only the two rH_1 objects exist; rH_2's object is "expired" and must be skipped.
    await env.MEDIA.put(assetKey("projects/pH_a/tasks/tH_a1/runs/rH_1/mA-1.png"), bytes1);
    await env.MEDIA.put(assetKey("projects/pH_a/tasks/tH_a1/runs/rH_1/mA-2.png"), bytes2);
  });

  it("streams a ZIP of the filtered images that still exist", async () => {
    const res = await call("GET", "/api/history/download?projectId=pH_a&model=mA");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="history-images-\d{8}-\d{6}\.zip"$/);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const zip = new Uint8Array(await res.arrayBuffer());
    expect([...zip.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]); // PK local header
    const view = new DataView(zip.buffer);
    expect(view.getUint32(zip.length - 22, true)).toBe(0x06054b50); // end of central directory
    expect(view.getUint16(zip.length - 22 + 10, true)).toBe(2); // two entries; the expired one skipped
    const text = new TextDecoder().decode(zip);
    expect(text).toContain("Alpha/Cats/rH_1_mA-1.png");
    expect(text).toContain("Alpha/Cats/rH_1_mA-2.png");
    expect(text).not.toContain("rH_2");
  });

  it("404s when no stored object matches the filters", async () => {
    const res = await call("GET", "/api/history/download?projectId=pH_b");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "No images match these filters" });
  });
});
