/** Project share links: one frozen link over several tasks, each with its own fields and results. */
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { fileUrlFor } from "../src/lib/files.ts";
import { api, login } from "./helpers.ts";

const BASE = "https://example.com";
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const ALL_FIELDS = { prompt: true, model: true, params: true, refs: true, timing: true, cost: true };
const NO_FIELDS = { prompt: false, model: false, params: false, refs: false, timing: false, cost: false };

interface Created { id: string; token: string; url: string; expiresAt: string; createdAt: string }
interface Seeded { tid: string; rid: string; imageRel: string }
interface PublicTask { taskName: string; kind: string; fields: Record<string, boolean>; groups: { createdAt?: string; inputs: Record<string, unknown>; results: Record<string, unknown>[] }[] }
interface PublicProject { v: number; projectName: string; expiresAt: string; tasks: PublicTask[] }

const publicGet = (path: string, init?: RequestInit) => SELF.fetch(`${BASE}${path}`, init);

async function makeProject(cookie: string, name = "Shared project"): Promise<string> {
  return ((await (await api("POST", "/api/projects", cookie, { name })).json()) as { id: string }).id;
}

/** A task in `pid` with one run of two results (m1 ok with an image, m2 failed), media in R2. */
async function seedTask(cookie: string, pid: string, name: string, tag: string): Promise<Seeded> {
  const tid = ((await (await api("POST", `/api/projects/${pid}/tasks`, cookie, { name, kind: "image" })).json()) as { id: string }).id;
  const rid = `run_${crypto.randomUUID().slice(0, 8)}`;
  const imageRel = `projects/${pid}/tasks/${tid}/runs/${rid}/m1-0.png`;
  await env.MEDIA.put(`assets/${imageRel}`, PNG, { httpMetadata: { contentType: "image/png" } });
  const inputs = { prompt: `PROMPT_${tag}`, compiledText: `COMPILED_${tag}`, negativePrompt: "", size: "1024*1024", n: 1, seed: 7, promptExtend: false, refs: [] };
  const results = [
    { modelKey: "m1", label: `Label ${tag}`, apiModel: `api-${tag}`, status: "ok", latencyMs: 900, estCost: 0.07, requestId: `REQ_${tag}`, images: [{ url: fileUrlFor(imageRel), width: 1, height: 1, bytes: 68 }] },
    { modelKey: "m2", label: `Other ${tag}`, apiModel: `api2-${tag}`, status: "error", error: `ERR_${tag}`, images: [] },
  ];
  await env.DB.batch([
    env.DB.prepare("INSERT INTO runs (id, task_id, created_at, status, inputs) VALUES (?, ?, ?, 'done', ?)").bind(rid, tid, new Date().toISOString(), JSON.stringify(inputs)),
    ...results.map((r, i) => env.DB.prepare("INSERT INTO run_results (run_id, model_key, idx, data) VALUES (?, ?, ?, ?)").bind(rid, r.modelKey, i, JSON.stringify(r))),
  ]);
  return { tid, rid, imageRel };
}

async function createProjectShare(cookie: string, pid: string, body: unknown): Promise<Created> {
  const res = await api("POST", `/api/projects/${pid}/shares`, cookie, body);
  expect(res.status).toBe(201);
  return await res.json() as Created;
}

const fakeResults = (n: number, tag = "") => Array.from({ length: n }, (_, i) => ({ runId: `run_${tag}${i}`, modelKey: "m1" }));

describe("project share management API", () => {
  it("requires a session and validates tasks, limits and ownership", async () => {
    const cookie = await login();
    const pid = await makeProject(cookie);
    const a = await seedTask(cookie, pid, "Task A", "A");
    const otherPid = await makeProject(cookie, "Other");
    const foreign = await seedTask(cookie, otherPid, "Foreign", "F");
    const post = (body: unknown) => api("POST", `/api/projects/${pid}/shares`, cookie, body);

    const unauth = await SELF.fetch(`${BASE}/api/projects/${pid}/shares`, { method: "POST" });
    expect(unauth.status).toBe(401);
    await unauth.arrayBuffer();

    expect((await post({ tasks: [] })).status).toBe(400);
    expect((await post({ tasks: [{ taskId: a.tid, fields: NO_FIELDS }] })).status).toBe(400);
    expect((await post({ tasks: [{ taskId: a.tid, fields: ALL_FIELDS }, { taskId: a.tid, fields: ALL_FIELDS }] })).status).toBe(400);
    expect((await post({ tasks: Array.from({ length: 21 }, (_, i) => ({ taskId: `t_${i}`, fields: ALL_FIELDS })) })).status).toBe(400);
    expect((await post({ tasks: [{ taskId: a.tid, results: fakeResults(51) }] })).status).toBe(400);
    const overTotal = Array.from({ length: 5 }, (_, i) => ({ taskId: `t_${i}`, results: fakeResults(41, `t${i}_`) }));
    const total = await post({ tasks: overTotal });
    expect(total.status).toBe(400);
    expect(await total.text()).toContain("200");
    expect((await post({ tasks: [{ taskId: foreign.tid, fields: ALL_FIELDS }] })).status).toBe(400);
    expect((await post({ tasks: [{ taskId: a.tid, results: [{ runId: foreign.rid, modelKey: "m1" }] }] })).status).toBe(400);
    const b = await seedTask(cookie, pid, "Task B", "B");
    const twice = { runId: a.rid, modelKey: "m1" };
    expect((await post({ tasks: [{ taskId: b.tid, results: [twice] }, { taskId: a.tid, results: [twice] }] })).status).toBe(400);
    expect((await api("POST", "/api/projects/p_missing/shares", cookie, { tasks: [{ taskId: a.tid, fields: ALL_FIELDS }] })).status).toBe(404);

    const created = await createProjectShare(cookie, pid, { tasks: [{ taskId: a.tid, fields: ALL_FIELDS, results: [{ runId: a.rid, modelKey: "m1" }] }] });
    expect(created.id).toMatch(/^psh_[0-9a-f]{12}$/);
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.url).toBe(`${BASE}/?share=${created.token}`);
    expect(Date.parse(created.expiresAt) - Date.parse(created.createdAt)).toBe(72 * 3600_000);
    const row = await env.DB.prepare("SELECT * FROM project_shares WHERE id = ?").bind(created.id).first<Record<string, string>>();
    expect(JSON.stringify(row)).not.toContain(created.token);
  });

  it("creates a link over 20 tasks", async () => {
    const cookie = await login();
    const pid = await makeProject(cookie);
    const seeded: Seeded[] = [];
    for (let i = 0; i < 20; i++) seeded.push(await seedTask(cookie, pid, `T${i}`, `T${i}`));
    const created = await createProjectShare(cookie, pid, {
      tasks: seeded.map((s) => ({ taskId: s.tid, fields: { ...NO_FIELDS, prompt: true }, results: [{ runId: s.rid, modelKey: "m1" }, { runId: s.rid, modelKey: "m2" }] })),
    });
    const view = await (await publicGet(`/s/${created.token}`)).json() as PublicProject;
    expect(view.tasks.map((t) => t.taskName)).toEqual(seeded.map((_, i) => `T${i}`));
    expect(view.tasks.every((t) => t.groups[0]!.results.length === 2)).toBe(true);
  });

  it("loads results over several run-id chunks and still checks ownership in each", async () => {
    const cookie = await login();
    const pid = await makeProject(cookie);
    const a = await seedTask(cookie, pid, "Task A", "A");
    const b = await seedTask(cookie, pid, "Task B", "B");
    /** Adds 50 single-result runs to a task, so two tasks together pass one 90-id chunk. */
    async function addRuns(tid: string, tag: string): Promise<string[]> {
      const ids = Array.from({ length: 50 }, (_, i) => `run_${tag}${i}_${crypto.randomUUID().slice(0, 6)}`);
      await env.DB.batch(ids.flatMap((rid, i) => [
        env.DB.prepare("INSERT INTO runs (id, task_id, created_at, status, inputs) VALUES (?, ?, ?, 'done', ?)").bind(rid, tid, new Date(Date.now() + i).toISOString(), JSON.stringify({ prompt: `P${i}`, refs: [] })),
        env.DB.prepare("INSERT INTO run_results (run_id, model_key, idx, data) VALUES (?, 'm1', 0, ?)").bind(rid, JSON.stringify({ modelKey: "m1", label: "L", status: "ok", images: [] })),
      ]));
      return ids;
    }
    const runsA = await addRuns(a.tid, "a");
    const runsB = await addRuns(b.tid, "b");
    const pick = (ids: string[]) => ids.map((runId) => ({ runId, modelKey: "m1" }));

    // Task B's run listed under task A lands at position 99, in the second chunk: rejected.
    const wrong = await api("POST", `/api/projects/${pid}/shares`, cookie, { tasks: [
      { taskId: b.tid, fields: NO_FIELDS, results: pick(runsB.slice(0, 49)) },
      { taskId: a.tid, fields: NO_FIELDS, results: pick([...runsA.slice(0, 49), runsB[49]!]) },
    ] });
    expect(wrong.status).toBe(400);
    await wrong.arrayBuffer();

    const created = await createProjectShare(cookie, pid, { tasks: [
      { taskId: a.tid, fields: NO_FIELDS, results: pick(runsA) },
      { taskId: b.tid, fields: NO_FIELDS, results: pick(runsB) },
    ] });
    const view = await (await publicGet(`/s/${created.token}`)).json() as PublicProject;
    expect(view.tasks.map((t) => t.groups.length)).toEqual([50, 50]);
  });

  it("lists active project links without tokens and revokes them through /api/shares/:id", async () => {
    const cookie = await login();
    const pid = await makeProject(cookie);
    const a = await seedTask(cookie, pid, "Task A", "A");
    const b = await seedTask(cookie, pid, "Task B", "B");
    const keep = await createProjectShare(cookie, pid, { tasks: [
      { taskId: a.tid, fields: ALL_FIELDS, results: [{ runId: a.rid, modelKey: "m1" }] },
      { taskId: b.tid, fields: NO_FIELDS, results: [{ runId: b.rid, modelKey: "m1" }, { runId: b.rid, modelKey: "m2" }] },
    ] });
    const revoked = await createProjectShare(cookie, pid, { tasks: [{ taskId: a.tid, fields: ALL_FIELDS }] });
    const expired = await createProjectShare(cookie, pid, { tasks: [{ taskId: b.tid, fields: ALL_FIELDS }] });
    await env.DB.prepare("UPDATE project_shares SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), expired.id).run();

    expect((await api("DELETE", `/api/shares/${revoked.id}`, cookie)).status).toBe(204);
    expect((await api("DELETE", `/api/shares/${revoked.id}`, cookie)).status).toBe(204);
    expect((await api("DELETE", "/api/shares/psh_unknown", cookie)).status).toBe(404);

    const text = await (await api("GET", `/api/projects/${pid}/shares`, cookie)).text();
    const { shares } = JSON.parse(text) as { shares: { id: string; taskCount: number; resultCount: number; taskNames: string[] }[] };
    expect(shares.map((s) => s.id)).toEqual([keep.id]);
    expect(shares[0]).toMatchObject({ taskCount: 2, resultCount: 3, taskNames: ["Task A", "Task B"] });
    expect(text).not.toContain(keep.token);

    for (const token of [revoked.token, expired.token, `${keep.token.slice(0, -1)}${keep.token.endsWith("A") ? "B" : "A"}`]) {
      const res = await publicGet(`/s/${token}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
    }
    const caps = await (await api("GET", "/api/capabilities", cookie)).json() as { projectShare?: boolean };
    expect(caps.projectShare).toBe(true);
  });
});

describe("public project share view", () => {
  it("shows each task with only its own fields and serves its media", async () => {
    const cookie = await login();
    const pid = await makeProject(cookie, "Campaign");
    const a = await seedTask(cookie, pid, "Task A", "A");
    const b = await seedTask(cookie, pid, "Task B", "B");
    const created = await createProjectShare(cookie, pid, { tasks: [
      { taskId: a.tid, fields: { ...NO_FIELDS, prompt: true }, results: [{ runId: a.rid, modelKey: "m1" }, { runId: a.rid, modelKey: "m2" }] },
      { taskId: b.tid, fields: { ...NO_FIELDS, model: true, cost: true, timing: true }, results: [{ runId: b.rid, modelKey: "m1" }, { runId: b.rid, modelKey: "m2" }] },
    ] });

    const res = await publicGet(`/s/${created.token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const text = await res.text();
    const view = JSON.parse(text) as PublicProject;
    expect(view).toMatchObject({ v: 2, projectName: "Campaign" });
    expect(view.tasks.map((t) => t.taskName)).toEqual(["Task A", "Task B"]);
    for (const leak of ["COMPILED_", "REQ_", "/files/", "assets", "projects/", "token_hash"]) expect(text).not.toContain(leak);

    const [ta, tb] = view.tasks as [PublicTask, PublicTask];
    const aText = JSON.stringify(ta);
    expect(aText).toContain("PROMPT_A");
    for (const leak of ["api-A", "Label A", "ERR_A", "0.07", "latencyMs", "estCost", "createdAt"]) expect(aText).not.toContain(leak);
    expect(ta.groups[0]!.results.map((r) => r.label)).toEqual(["Result 1", "Result 2"]);

    const bText = JSON.stringify(tb);
    expect(bText).not.toContain("PROMPT_B");
    expect(bText).toContain("api-B");
    expect(bText).toContain("ERR_B");
    expect(tb.groups[0]!.createdAt).toBeTruthy();

    const mediaUrl = (ta.groups[0]!.results[0]!.media as { url: string }[])[0]!.url;
    expect(mediaUrl).toMatch(new RegExp(`^/s/${created.token}/m/\\d+$`));
    const media = await publicGet(mediaUrl);
    expect(media.status).toBe(200);
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(PNG);
    const bMedia = (tb.groups[0]!.results[0]!.media as { url: string }[])[0]!.url;
    expect(bMedia).not.toBe(mediaUrl);
    const missing = await publicGet(`/s/${created.token}/m/99`);
    expect(missing.status).toBe(404);
    await missing.arrayBuffer();
  });
});
