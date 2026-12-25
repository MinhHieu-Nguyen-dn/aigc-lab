/** Editing the content of share links: stored and recovered selections, unchanged URL and expiry, D1 limits. */
import { SELF, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { fileUrlFor } from "../src/lib/files.ts";
import { api, login } from "./helpers.ts";

const NO_FIELDS = { prompt: false, model: false, params: false, refs: false, timing: false, cost: false };
const PROMPT = { ...NO_FIELDS, prompt: true };
const MODEL = { ...NO_FIELDS, prompt: true, model: true };

interface Created { id: string; token: string; url: string; expiresAt: string; createdAt: string }
interface Pick { runId: string; modelKey: string }
interface TaskPick { taskId: string; fields: Record<string, boolean>; results: Pick[] }
interface Content { projectId: string; tasks: TaskPick[]; missing: { kind: string; reason: string; taskName: string; label?: string }[] }
interface Section { taskName: string; groups: { inputs: { prompt?: string }; results: { label: string; media: { url: string }[] }[] }[] }
interface PublicView extends Section { v: number; projectName?: string; expiresAt: string; tasks: Section[] }

const pick = (runId: string, ...keys: string[]): Pick[] => keys.map((modelKey) => ({ runId, modelKey }));

async function makeProject(cookie: string, name = "Editable"): Promise<string> {
  return ((await (await api("POST", "/api/projects", cookie, { name })).json()) as { id: string }).id;
}

async function makeTask(cookie: string, pid: string, name: string): Promise<string> {
  return ((await (await api("POST", `/api/projects/${pid}/tasks`, cookie, { name, kind: "image" })).json()) as { id: string }).id;
}

/** A run with an image from "qwen-image-3.0", a video from "wan-2" and a failed "broken" result (no media). */
async function addRun(pid: string, tid: string, tag: string): Promise<string> {
  const rid = `run_${crypto.randomUUID().slice(0, 12)}`;
  const base = `projects/${pid}/tasks/${tid}/runs/${rid}`;
  const results = [
    { modelKey: "qwen-image-3.0", label: `Qwen ${tag}`, status: "ok", images: [{ url: fileUrlFor(`${base}/qwen-image-3.0-0.png`), width: 1, height: 1, bytes: 1 }] },
    { modelKey: "wan-2", label: `Wan ${tag}`, status: "ok", images: [], videos: [{ url: fileUrlFor(`${base}/wan-2-0.mp4`), bytes: 1 }] },
    { modelKey: "broken", label: `Broken ${tag}`, status: "error", error: "boom", images: [] },
  ];
  await env.DB.batch([
    env.DB.prepare("INSERT INTO runs (id, task_id, created_at, status, inputs) VALUES (?, ?, ?, 'done', ?)")
      .bind(rid, tid, new Date().toISOString(), JSON.stringify({ prompt: `PROMPT_${tag}`, negativePrompt: "", refs: [] })),
    ...results.map((r, i) => env.DB.prepare("INSERT INTO run_results (run_id, model_key, idx, data) VALUES (?, ?, ?, ?)").bind(rid, r.modelKey, i, JSON.stringify(r))),
  ]);
  return rid;
}

async function created(res: Response): Promise<Created> {
  expect(res.status).toBe(201);
  return await res.json() as Created;
}
const taskLink = async (cookie: string, tid: string, fields: object, results: Pick[]) =>
  created(await api("POST", `/api/tasks/${tid}/shares`, cookie, { fields, results }));
const projectLink = async (cookie: string, pid: string, tasks: TaskPick[]) =>
  created(await api("POST", `/api/projects/${pid}/shares`, cookie, { tasks }));

async function content(cookie: string, id: string): Promise<Content> {
  const res = await api("GET", `/api/shares/${id}/content`, cookie);
  expect(res.status).toBe(200);
  return await res.json() as Content;
}
async function put(cookie: string, id: string, body: unknown): Promise<number> {
  const res = await api("PUT", `/api/shares/${id}/content`, cookie, body);
  await res.arrayBuffer();
  return res.status;
}
async function view(token: string): Promise<PublicView> {
  const res = await SELF.fetch(`https://example.com/s/${token}`);
  expect(res.status).toBe(200);
  return await res.json() as PublicView;
}
const row = (table: string, id: string) => env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first<Record<string, string | null>>();
/** Makes a link look like one created before selections were stored. */
const forgetSelection = (table: string, id: string) => env.DB.prepare(`UPDATE ${table} SET selection = NULL WHERE id = ?`).bind(id).run();

/** Project with tasks A and B, one run each. */
async function seed(cookie: string) {
  const pid = await makeProject(cookie);
  const [a, b] = [await makeTask(cookie, pid, "Task A"), await makeTask(cookie, pid, "Task B")];
  return { pid, a, b, runA: await addRun(pid, a, "A"), runB: await addRun(pid, b, "B") };
}

describe("editing a task link", () => {
  it("grows into a multi-task link and back, keeping URL and expiry", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const link = await taskLink(cookie, s.a, PROMPT, pick(s.runA, "qwen-image-3.0"));
    const before = await row("task_shares", link.id);
    expect(await content(cookie, link.id)).toEqual({ projectId: s.pid, tasks: [{ taskId: s.a, fields: PROMPT, results: pick(s.runA, "qwen-image-3.0") }], missing: [] });

    const both = [
      { taskId: s.a, fields: PROMPT, results: pick(s.runA, "qwen-image-3.0") },
      { taskId: s.b, fields: MODEL, results: pick(s.runB, "wan-2", "broken") },
    ];
    // A stray lifetime in the body changes nothing.
    const res = await api("PUT", `/api/shares/${link.id}/content`, cookie, { tasks: both, hours: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: link.id, createdAt: link.createdAt, expiresAt: link.expiresAt });
    const multi = await view(link.token);
    expect(multi).toMatchObject({ v: 2, projectName: "Editable", expiresAt: link.expiresAt });
    expect(multi.tasks.map((t) => t.taskName)).toEqual(["Task A", "Task B"]);
    expect(multi.tasks[1]!.groups[0]!.results.map((r) => r.label)).toEqual(["Wan B", "Broken B"]);
    expect(await content(cookie, link.id)).toEqual({ projectId: s.pid, tasks: both, missing: [] });

    const list = await (await api("GET", `/api/tasks/${s.a}/shares`, cookie)).json() as { shares: unknown[] };
    expect(list.shares).toEqual([{ id: link.id, createdAt: link.createdAt, expiresAt: link.expiresAt, fields: MODEL, resultCount: 3, taskCount: 2, taskNames: ["Task A", "Task B"] }]);

    expect(await put(cookie, link.id, { tasks: [{ taskId: s.a, fields: MODEL, results: pick(s.runA, "wan-2") }] })).toBe(200);
    const single = await view(link.token);
    expect(single).toMatchObject({ v: 1, taskName: "Task A", expiresAt: link.expiresAt });
    expect(single).not.toHaveProperty("projectName");
    expect(single.groups[0]!.results.map((r) => r.label)).toEqual(["Wan A"]);

    const after = await row("task_shares", link.id);
    for (const key of ["token_hash", "task_id", "created_at", "expires_at", "revoked_at"]) expect(after![key], key).toBe(before![key]);
  });

  it("stores a project snapshot when the link covers only another task", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const link = await taskLink(cookie, s.a, PROMPT, []);
    expect(await put(cookie, link.id, { tasks: [{ taskId: s.b, fields: PROMPT, results: [] }] })).toBe(200);
    const shown = await view(link.token);
    expect(shown.v).toBe(2);
    expect(shown.tasks.map((t) => t.taskName)).toEqual(["Task B"]);
  });

  it("freezes the current data again on save, and only then", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    await api("PATCH", `/api/tasks/${s.a}`, cookie, { prompt: "first" });
    const link = await taskLink(cookie, s.a, PROMPT, []);
    await api("PATCH", `/api/tasks/${s.a}`, cookie, { prompt: "second" });
    expect((await view(link.token)).groups[0]!.inputs.prompt).toBe("first");
    expect(await put(cookie, link.id, { tasks: (await content(cookie, link.id)).tasks })).toBe(200);
    expect((await view(link.token)).groups[0]!.inputs.prompt).toBe("second");
  });
});

describe("editing a project link", () => {
  it("adds and removes tasks, results and fields, keeping URL and expiry", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const link = await projectLink(cookie, s.pid, [{ taskId: s.a, fields: MODEL, results: pick(s.runA, "qwen-image-3.0", "wan-2") }]);
    const before = await row("project_shares", link.id);
    const next = [{ taskId: s.a, fields: PROMPT, results: pick(s.runA, "wan-2") }, { taskId: s.b, fields: NO_FIELDS, results: pick(s.runB, "qwen-image-3.0") }];
    expect(await put(cookie, link.id, { tasks: next })).toBe(200);
    expect(await content(cookie, link.id)).toEqual({ projectId: s.pid, tasks: next, missing: [] });
    const shown = await view(link.token);
    expect(shown.expiresAt).toBe(link.expiresAt);
    expect(shown.tasks.map((t) => t.groups[0]!.results.length)).toEqual([1, 1]);
    expect(JSON.stringify(shown)).not.toContain("Wan A");

    // Down to one task a project link stays a project link.
    expect(await put(cookie, link.id, { tasks: [next[1]] })).toBe(200);
    expect((await view(link.token)).v).toBe(2);
    const after = await row("project_shares", link.id);
    for (const key of ["token_hash", "project_id", "created_at", "expires_at", "revoked_at"]) expect(after![key], key).toBe(before![key]);
  });

  it("reports tasks and results deleted since the link was saved", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const link = await projectLink(cookie, s.pid, [
      { taskId: s.a, fields: PROMPT, results: pick(s.runA, "wan-2") }, { taskId: s.b, fields: PROMPT, results: pick(s.runB, "wan-2") },
    ]);
    await api("DELETE", `/api/tasks/${s.a}`, cookie);
    await env.DB.prepare("DELETE FROM runs WHERE id = ?").bind(s.runB).run();
    expect(await content(cookie, link.id)).toEqual({
      projectId: s.pid, tasks: [{ taskId: s.b, fields: PROMPT, results: [] }],
      missing: [{ kind: "task", reason: "deleted", taskName: "Task A" }, { kind: "result", reason: "deleted", taskName: "Task B", label: "wan-2" }],
    });
  });
});

describe("links created before selections were stored", () => {
  it("recovers model keys from the snapshot when the model field is shared", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const task = await taskLink(cookie, s.a, MODEL, pick(s.runA, "qwen-image-3.0", "broken"));
    const entries = [{ taskId: s.b, fields: MODEL, results: pick(s.runB, "wan-2", "broken") }, { taskId: s.a, fields: MODEL, results: pick(s.runA, "qwen-image-3.0") }];
    const project = await projectLink(cookie, s.pid, entries);
    await forgetSelection("task_shares", task.id);
    await forgetSelection("project_shares", project.id);
    expect(await content(cookie, task.id)).toEqual({ projectId: s.pid, tasks: [{ taskId: s.a, fields: MODEL, results: pick(s.runA, "qwen-image-3.0", "broken") }], missing: [] });
    expect(await content(cookie, project.id)).toEqual({ projectId: s.pid, tasks: entries, missing: [] });

    // Saving writes the selection, so later edits no longer depend on recovery.
    expect(await put(cookie, task.id, { tasks: (await content(cookie, task.id)).tasks })).toBe(200);
    expect(JSON.parse((await row("task_shares", task.id))!.selection!).tasks).toHaveLength(1);
  });

  it("recovers model keys from media file names without the model field and reports the rest", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const all = ["qwen-image-3.0", "wan-2", "broken"];
    const task = await taskLink(cookie, s.a, PROMPT, pick(s.runA, ...all));
    const project = await projectLink(cookie, s.pid, [{ taskId: s.b, fields: NO_FIELDS, results: pick(s.runB, ...all) }]);
    await forgetSelection("task_shares", task.id);
    await forgetSelection("project_shares", project.id);
    expect(await content(cookie, task.id)).toEqual({
      projectId: s.pid, tasks: [{ taskId: s.a, fields: PROMPT, results: pick(s.runA, "qwen-image-3.0", "wan-2") }],
      missing: [{ kind: "result", reason: "unknown", taskName: "Task A", label: "Result 3" }],
    });
    expect(await content(cookie, project.id)).toEqual({
      projectId: s.pid, tasks: [{ taskId: s.b, fields: NO_FIELDS, results: pick(s.runB, "qwen-image-3.0", "wan-2") }],
      missing: [{ kind: "result", reason: "unknown", taskName: "Task B", label: "Result 3" }],
    });
  });

  it("identifies inputs-only sections by an unambiguous task name, else reports them", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const twins = [await makeTask(cookie, s.pid, "Twin"), await makeTask(cookie, s.pid, "Twin")];
    const link = await projectLink(cookie, s.pid, [s.a, twins[0]!].map((taskId) => ({ taskId, fields: PROMPT, results: [] })));
    await forgetSelection("project_shares", link.id);
    expect(await content(cookie, link.id)).toEqual({
      projectId: s.pid, tasks: [{ taskId: s.a, fields: PROMPT, results: [] }],
      missing: [{ kind: "task", reason: "unknown", taskName: "Twin" }],
    });
  });

  it("reports a deleted task and a deleted run", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const link = await projectLink(cookie, s.pid, [
      { taskId: s.a, fields: PROMPT, results: pick(s.runA, "wan-2") }, { taskId: s.b, fields: PROMPT, results: pick(s.runB, "wan-2") },
    ]);
    await forgetSelection("project_shares", link.id);
    await api("DELETE", `/api/tasks/${s.a}`, cookie);
    await env.DB.prepare("DELETE FROM runs WHERE id = ?").bind(s.runB).run();
    expect(await content(cookie, link.id)).toEqual({
      projectId: s.pid, tasks: [{ taskId: s.b, fields: PROMPT, results: [] }],
      missing: [{ kind: "task", reason: "deleted", taskName: "Task A" }, { kind: "result", reason: "deleted", taskName: "Task B", label: "Result 1" }],
    });
  });
});

describe("content route guards", () => {
  it("requires a session and is not reachable through the public share paths", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const link = await taskLink(cookie, s.a, PROMPT, []);
    const before = await row("task_shares", link.id);
    const body = JSON.stringify({ tasks: [{ taskId: s.b, fields: PROMPT }] });
    for (const [method, path, status] of [
      ["GET", `/api/shares/${link.id}/content`, 401], ["PUT", `/api/shares/${link.id}/content`, 401],
      ["GET", `/s/${link.token}/content`, 404], ["PUT", `/s/${link.token}/content`, 404], ["PUT", `/s/${link.token}`, 405],
    ] as const) {
      const res = await SELF.fetch(`https://example.com${path}`, { method, ...(method === "PUT" ? { body } : {}) });
      expect(res.status, `${method} ${path}`).toBe(status);
      await res.arrayBuffer();
    }
    expect(await row("task_shares", link.id)).toEqual(before);
    const caps = await (await api("GET", "/api/capabilities", cookie)).json() as { shareContentEdit?: boolean };
    expect(caps.shareContentEdit).toBe(true);
  });

  it("rejects invalid selections and tasks or results of another project without changing the link", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const other = await seed(cookie);
    const task = await taskLink(cookie, s.a, PROMPT, []);
    const project = await projectLink(cookie, s.pid, [{ taskId: s.a, fields: PROMPT, results: [] }]);
    for (const [table, id] of [["task_shares", task.id], ["project_shares", project.id]] as const) {
      const before = await row(table, id);
      for (const tasks of [
        undefined, [], [{ taskId: s.a, fields: NO_FIELDS }],
        [{ taskId: s.a, fields: PROMPT }, { taskId: other.a, fields: PROMPT }],
        [{ taskId: other.a, fields: PROMPT, results: pick(other.runA, "wan-2") }],
        [{ taskId: s.a, fields: PROMPT, results: pick(other.runA, "wan-2") }],
        [{ taskId: s.a, fields: PROMPT, results: pick(s.runB, "wan-2") }],
      ]) expect(await put(cookie, id, { tasks }), JSON.stringify(tasks)).toBe(400);
      expect(await row(table, id)).toEqual(before);
    }
  });

  it("answers 404 for revoked, expired and unknown links", async () => {
    const cookie = await login();
    const s = await seed(cookie);
    const tasks = [{ taskId: s.a, fields: PROMPT, results: [] }];
    const ids = ["sh_unknown"];
    for (const table of ["task_shares", "project_shares"]) {
      const make = () => (table === "task_shares" ? taskLink(cookie, s.a, PROMPT, []) : projectLink(cookie, s.pid, tasks));
      const [revoked, expired] = [await make(), await make()];
      await api("DELETE", `/api/shares/${revoked.id}`, cookie);
      await env.DB.prepare(`UPDATE ${table} SET expires_at = ? WHERE id = ?`).bind(new Date(Date.now() - 1000).toISOString(), expired.id).run();
      ids.push(revoked.id, expired.id);
    }
    for (const id of ids) {
      const res = await api("GET", `/api/shares/${id}/content`, cookie);
      expect(res.status, id).toBe(404);
      await res.arrayBuffer();
      expect(await put(cookie, id, { tasks }), id).toBe(404);
    }
  });
});

describe("D1 free-plan limits", () => {
  /** D1 binding that counts statements and records the largest number of bound parameters. */
  function meteredDb(): { db: D1Database; stats: { queries: number; maxParams: number } } {
    const stats = { queries: 0, maxParams: 0 };
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare") {
          return (sql: string) => {
            stats.queries++;
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get(st, k) {
                if (k === "bind") return (...params: unknown[]) => { stats.maxParams = Math.max(stats.maxParams, params.length); return st.bind(...params); };
                const value = Reflect.get(st, k) as unknown;
                return typeof value === "function" ? value.bind(st) : value;
              },
            });
          };
        }
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { db, stats };
  }

  it("stays under 50 queries and 100 bound parameters with 20 tasks and 200 results in 200 runs", async () => {
    const cookie = await login();
    const pid = await makeProject(cookie);
    const tasks: TaskPick[] = [];
    for (let t = 0; t < 20; t++) {
      const taskId = await makeTask(cookie, pid, `T${t}`);
      const runIds = Array.from({ length: 10 }, (_, i) => `run_${crypto.randomUUID().slice(0, 12)}_${i}`);
      await env.DB.batch(runIds.flatMap((rid) => [
        env.DB.prepare("INSERT INTO runs (id, task_id, created_at, status, inputs) VALUES (?, ?, ?, 'done', ?)").bind(rid, taskId, new Date().toISOString(), JSON.stringify({ prompt: "p", refs: [] })),
        env.DB.prepare("INSERT INTO run_results (run_id, model_key, idx, data) VALUES (?, 'm1', 0, ?)").bind(rid, JSON.stringify({ modelKey: "m1", label: "L", status: "ok", images: [] })),
      ]));
      tasks.push({ taskId, fields: MODEL, results: runIds.map((runId) => ({ runId, modelKey: "m1" })) });
    }
    const metered = async (method: string, path: string, body?: unknown) => {
      const { db, stats } = meteredDb();
      const exec = createExecutionContext();
      const req = new Request(`https://example.com${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const res = await worker.fetch(req, { ...env, DB: db } as Env, exec);
      await waitOnExecutionContext(exec);
      expect(res.status, `${method} ${path}`).toBe(200);
      expect(stats.queries).toBeGreaterThan(0);
      expect(stats.queries, `${method} ${path} queries`).toBeLessThan(50);
      expect(stats.maxParams, `${method} ${path} params`).toBeLessThanOrEqual(100);
      return await res.json();
    };
    const sorted = (c: Content) => c.tasks.map((t) => ({ ...t, results: [...t.results].sort((a, b) => a.runId.localeCompare(b.runId)) }));
    const expected = sorted({ projectId: pid, tasks, missing: [] });

    const project = await projectLink(cookie, pid, [{ taskId: tasks[0]!.taskId, fields: PROMPT, results: [] }]);
    const task = await taskLink(cookie, tasks[0]!.taskId, PROMPT, []);
    for (const [table, id] of [["project_shares", project.id], ["task_shares", task.id]] as const) {
      await metered("PUT", `/api/shares/${id}/content`, { tasks });
      expect(sorted(await metered("GET", `/api/shares/${id}/content`) as Content)).toEqual(expected);
      await forgetSelection(table, id);
      const recovered = await metered("GET", `/api/shares/${id}/content`) as Content;
      expect(sorted(recovered)).toEqual(expected);
      expect(recovered.missing).toEqual([]);
    }
  });
});
