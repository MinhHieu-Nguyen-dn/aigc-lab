/** Share link lifetime: chosen at creation (1-168 h, default 72) and edited later as total hours from creation. */
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api, login } from "./helpers.ts";

const HOUR = 3600_000;
interface Created { id: string; token: string; expiresAt: string; createdAt: string }

async function makeTask(cookie: string): Promise<{ pid: string; tid: string }> {
  const project = await (await api("POST", "/api/projects", cookie, { name: "Expiry" })).json() as { id: string };
  const task = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "T1", kind: "image" })).json() as { id: string };
  return { pid: project.id, tid: task.id };
}

const taskLink = (cookie: string, tid: string, extra: Record<string, unknown> = {}) =>
  api("POST", `/api/tasks/${tid}/shares`, cookie, { fields: { prompt: true }, ...extra });
const projectLink = (cookie: string, pid: string, tid: string, extra: Record<string, unknown> = {}) =>
  api("POST", `/api/projects/${pid}/shares`, cookie, { tasks: [{ taskId: tid, fields: { prompt: true } }], ...extra });
const lifetime = (c: { createdAt: string; expiresAt: string }) => Date.parse(c.expiresAt) - Date.parse(c.createdAt);
const publicStatus = async (token: string) => (await SELF.fetch(`https://example.com/s/${token}`)).status;

/** Moves a link's creation (and expiry) back in time, as if it had been made `hours` ago. */
async function age(table: "task_shares" | "project_shares", id: string, hours: number): Promise<void> {
  await env.DB.prepare(`UPDATE ${table} SET created_at = ?, expires_at = ? WHERE id = ?`)
    .bind(new Date(Date.now() - hours * HOUR).toISOString(), new Date(Date.now() + HOUR).toISOString(), id).run();
}

describe("share link lifetime at creation", () => {
  it("defaults to 72 hours and accepts 1-168 whole hours for both kinds of link", async () => {
    const cookie = await login();
    const { pid, tid } = await makeTask(cookie);
    expect(lifetime(await (await taskLink(cookie, tid)).json() as Created)).toBe(72 * HOUR);
    for (const hours of [1, 5, 168]) {
      const t = await taskLink(cookie, tid, { hours });
      expect(t.status).toBe(201);
      expect(lifetime(await t.json() as Created)).toBe(hours * HOUR);
      const p = await projectLink(cookie, pid, tid, { hours });
      expect(p.status).toBe(201);
      expect(lifetime(await p.json() as Created)).toBe(hours * HOUR);
    }
    const listed = await (await api("GET", `/api/tasks/${tid}/shares`, cookie)).json() as { shares: Created[] };
    expect(listed.shares.map(lifetime).sort((a, b) => a - b)).toEqual([1, 5, 72, 168].map((h) => h * HOUR));
  });

  it("rejects hours outside 1-168 or not a whole number", async () => {
    const cookie = await login();
    const { pid, tid } = await makeTask(cookie);
    for (const hours of [0, -1, 169, 1.5, "24", true]) {
      expect((await taskLink(cookie, tid, { hours })).status).toBe(400);
      expect((await projectLink(cookie, pid, tid, { hours })).status).toBe(400);
    }
  });
});

describe("PATCH /api/shares/:id", () => {
  it("sets the lifetime from creation for task and project links, keeping the URL working", async () => {
    const cookie = await login();
    const { pid, tid } = await makeTask(cookie);
    for (const res of [await taskLink(cookie, tid), await projectLink(cookie, pid, tid)]) {
      const created = await res.json() as Created;
      for (const hours of [168, 2]) {
        const patched = await api("PATCH", `/api/shares/${created.id}`, cookie, { hours });
        expect(patched.status).toBe(200);
        const body = await patched.json() as Created;
        expect(body).toMatchObject({ id: created.id, createdAt: created.createdAt });
        expect(lifetime(body)).toBe(hours * HOUR);
      }
      expect(await publicStatus(created.token)).toBe(200);
    }
    const listed = await (await api("GET", `/api/projects/${pid}/shares`, cookie)).json() as { shares: Created[] };
    expect(listed.shares.map(lifetime)).toEqual([2 * HOUR]);
  });

  it("validates hours, needs a session and refuses a lifetime that has already run out", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie);
    const created = await (await taskLink(cookie, tid)).json() as Created;
    expect((await api("PATCH", `/api/shares/${created.id}`, cookie, {})).status).toBe(400);
    expect((await api("PATCH", `/api/shares/${created.id}`, cookie, { hours: 169 })).status).toBe(400);
    const anon = await SELF.fetch(`https://example.com/api/shares/${created.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ hours: 5 }),
    });
    expect([401, 302]).toContain(anon.status);

    await age("task_shares", created.id, 10);
    expect((await api("PATCH", `/api/shares/${created.id}`, cookie, { hours: 5 })).status).toBe(400);
    expect((await api("PATCH", `/api/shares/${created.id}`, cookie, { hours: 24 })).status).toBe(200);
    expect(await publicStatus(created.token)).toBe(200);
  });

  it("answers 404 for unknown, revoked and expired links, and an expired link stays dead", async () => {
    const cookie = await login();
    const { pid, tid } = await makeTask(cookie);
    expect((await api("PATCH", "/api/shares/sh_missing", cookie, { hours: 5 })).status).toBe(404);

    const revoked = await (await taskLink(cookie, tid)).json() as Created;
    expect((await api("DELETE", `/api/shares/${revoked.id}`, cookie)).status).toBe(204);
    expect((await api("PATCH", `/api/shares/${revoked.id}`, cookie, { hours: 100 })).status).toBe(404);
    expect(await publicStatus(revoked.token)).toBe(404);

    const expired = await (await projectLink(cookie, pid, tid, { hours: 1 })).json() as Created;
    await env.DB.prepare("UPDATE project_shares SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), expired.id).run();
    expect(await publicStatus(expired.token)).toBe(404);
    expect((await api("PATCH", `/api/shares/${expired.id}`, cookie, { hours: 168 })).status).toBe(404);
    expect(await publicStatus(expired.token)).toBe(404);
  });
});
