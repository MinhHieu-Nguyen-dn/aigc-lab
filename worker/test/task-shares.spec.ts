/** Task share links: authenticated create/list/revoke, frozen allow-listed snapshot, public /s/ routes. */
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { fileUrlFor } from "../src/lib/files.ts";
import { api, login } from "./helpers.ts";

const BASE = "https://example.com";
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const MP4 = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
const ALL_FIELDS = { prompt: true, model: true, params: true, refs: true, timing: true, cost: true };
const NO_FIELDS = { prompt: false, model: false, params: false, refs: false, timing: false, cost: false };

interface Seeded { tid: string; rid: string; imageRel: string; videoRel: string; refRel: string }
interface Created { id: string; token: string; url: string; expiresAt: string; createdAt: string }

async function makeTask(cookie: string, name: string): Promise<{ pid: string; tid: string }> {
  const project = await (await api("POST", "/api/projects", cookie, { name: "Share" })).json() as { id: string };
  const task = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name, kind: "image" })).json() as { id: string };
  return { pid: project.id, tid: task.id };
}

/** One run with an image result, a video result and a failed result, plus R2 objects for the media. */
async function seedRun(cookie: string, name = "RTC1"): Promise<Seeded> {
  const { pid, tid } = await makeTask(cookie, name);
  const rid = `run_${crypto.randomUUID().slice(0, 8)}`;
  const base = `projects/${pid}/tasks/${tid}`;
  const refRel = `${base}/refs/ref 1.png`;
  const imageRel = `${base}/runs/${rid}/m1-0.png`;
  const videoRel = `${base}/runs/${rid}/m2-0.mp4`;
  await env.MEDIA.put(`assets/${refRel}`, PNG, { httpMetadata: { contentType: "image/png" } });
  await env.MEDIA.put(`assets/${imageRel}`, PNG, { httpMetadata: { contentType: "image/png" } });
  await env.MEDIA.put(`assets/${videoRel}`, MP4, { httpMetadata: { contentType: "video/mp4" } });
  const inputs = {
    prompt: "SECRET_PROMPT a cat", compiledText: "COMPILED_TEXT", negativePrompt: "blurry", size: "1024*1024", n: 1, seed: 7, promptExtend: false,
    refs: [{ id: "ref_1", order: 0, filename: "ref 1.png", mime: "image/png", bytes: PNG.byteLength, url: fileUrlFor(refRel), media: "image", role: "ref" }],
  };
  const hidden = { requestId: "REQ_ID_X", upstreamTaskId: "UPSTREAM_X", usage: { secret: "USAGE_X" }, payload: { p: "PAYLOAD_X" }, request: { r: "REQUEST_X" }, omittedParams: [] };
  const results = [
    { ...hidden, modelKey: "m1", label: "Model One", apiModel: "api-one", status: "ok", latencyMs: 1200, estCost: 0.04, images: [{ url: fileUrlFor(imageRel), width: 1, height: 1, bytes: 68 }] },
    { ...hidden, modelKey: "m2", label: "Model Two", apiModel: "api-two", status: "ok", submittedAt: "2026-12-22T00:00:01.000Z", images: [], videos: [{ url: fileUrlFor(videoRel), bytes: 16, durationSec: 5, width: 2, height: 2 }] },
    { ...hidden, modelKey: "m3", label: "Model Three", apiModel: "api-three", status: "error", error: "boom", images: [{ url: "/files/translations/x.png", width: 1, height: 1, bytes: 1 }] },
  ];
  await env.DB.batch([
    env.DB.prepare("INSERT INTO runs (id, task_id, created_at, status, inputs) VALUES (?, ?, ?, 'done', ?)").bind(rid, tid, new Date().toISOString(), JSON.stringify(inputs)),
    ...results.map((r, i) => env.DB.prepare("INSERT INTO run_results (run_id, model_key, idx, data) VALUES (?, ?, ?, ?)").bind(rid, r.modelKey, i, JSON.stringify(r))),
  ]);
  return { tid, rid, imageRel, videoRel, refRel };
}

async function createShare(cookie: string, tid: string, body: unknown): Promise<Created> {
  const res = await api("POST", `/api/tasks/${tid}/shares`, cookie, body);
  expect(res.status).toBe(201);
  return await res.json() as Created;
}

const publicGet = (path: string, init?: RequestInit) => SELF.fetch(`${BASE}${path}`, init);

describe("share management API", () => {
  it("requires a session, validates the selection and returns a one-time token", async () => {
    const cookie = await login();
    const s = await seedRun(cookie);
    const other = await seedRun(cookie, "Other");
    const unauth = await SELF.fetch(`${BASE}/api/tasks/${s.tid}/shares`, { method: "POST" });
    expect(unauth.status).toBe(401);
    await unauth.arrayBuffer();

    expect((await api("POST", `/api/tasks/${s.tid}/shares`, cookie, { fields: NO_FIELDS, results: [] })).status).toBe(400);
    expect((await api("POST", `/api/tasks/${s.tid}/shares`, cookie, { fields: NO_FIELDS, results: [{ runId: other.rid, modelKey: "m1" }] })).status).toBe(400);
    expect((await api("POST", `/api/tasks/${s.tid}/shares`, cookie, { results: [{ runId: s.rid, modelKey: "nope" }] })).status).toBe(400);
    expect((await api("POST", `/api/tasks/${s.tid}/shares`, cookie, { results: [{ runId: s.rid }] })).status).toBe(400);
    expect((await api("POST", "/api/tasks/t_missing/shares", cookie, { fields: ALL_FIELDS })).status).toBe(404);

    const created = await createShare(cookie, s.tid, { fields: { ...NO_FIELDS, prompt: true, bogus: true }, results: [{ runId: s.rid, modelKey: "m1" }] });
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.id).toMatch(/^sh_[0-9a-f]{12}$/);
    expect(created.url).toBe(`${BASE}/?share=${created.token}`);
    expect(Date.parse(created.expiresAt) - Date.parse(created.createdAt)).toBe(72 * 3600_000);

    const row = await env.DB.prepare("SELECT * FROM task_shares WHERE id = ?").bind(created.id).first<Record<string, string>>();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(created.token));
    expect(row!.token_hash).toBe([...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join(""));
    expect(JSON.stringify(row)).not.toContain(created.token);
    expect(JSON.parse(row!.snapshot).fields).not.toHaveProperty("bogus");
  });

  it("lists only active links without tokens and revokes them", async () => {
    const cookie = await login();
    const s = await seedRun(cookie);
    const a = await createShare(cookie, s.tid, { fields: ALL_FIELDS, results: [{ runId: s.rid, modelKey: "m1" }, { runId: s.rid, modelKey: "m2" }] });
    const b = await createShare(cookie, s.tid, { fields: { ...NO_FIELDS, prompt: true } });
    const c = await createShare(cookie, s.tid, { fields: { ...NO_FIELDS, cost: true } });
    await env.DB.prepare("UPDATE task_shares SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), c.id).run();

    const del = await api("DELETE", `/api/shares/${b.id}`, cookie);
    expect(del.status).toBe(204);
    expect((await api("DELETE", "/api/shares/sh_unknown", cookie)).status).toBe(404);

    const list = await api("GET", `/api/tasks/${s.tid}/shares`, cookie);
    const text = await list.text();
    const { shares } = JSON.parse(text) as { shares: { id: string; resultCount: number; fields: Record<string, boolean> }[] };
    expect(shares.map((x) => x.id)).toEqual([a.id]);
    expect(shares[0]!.resultCount).toBe(2);
    expect(shares[0]!.fields).toEqual(ALL_FIELDS);
    expect(text).not.toContain(a.token);
    expect((await publicGet(`/s/${b.token}`)).status).toBe(404);

    const caps = await (await api("GET", "/api/capabilities", cookie)).json() as { taskShare?: boolean };
    expect(caps.taskShare).toBe(true);
  });
});

describe("public share view", () => {
  it("exposes only the selected fields and never internal paths or request data", async () => {
    const cookie = await login();
    const s = await seedRun(cookie);
    const created = await createShare(cookie, s.tid, { fields: NO_FIELDS, results: [{ runId: s.rid, modelKey: "m2" }, { runId: s.rid, modelKey: "m1" }] });
    const res = await publicGet(`/s/${created.token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    const text = await res.text();
    for (const leak of ["/files/", "projects/", "SECRET_PROMPT", "COMPILED_TEXT", "REQ_ID_X", "UPSTREAM_X", "USAGE_X", "PAYLOAD_X", "REQUEST_X", "api-one", "Model One", "assets"]) {
      expect(text, leak).not.toContain(leak);
    }
    const view = JSON.parse(text) as { taskName: string; expiresAt: string; groups: { inputs: Record<string, unknown>; results: Record<string, unknown>[] }[] };
    expect(view.taskName).toBe("RTC1");
    expect(view.expiresAt).toBe(created.expiresAt);
    expect(view.groups).toHaveLength(1);
    expect(view.groups[0]!.inputs).toEqual({});
    const [r1, r2] = view.groups[0]!.results;
    expect(r1).toMatchObject({ modelKey: "r1", label: "Result 1", status: "ok", media: [{ kind: "image", url: `/s/${created.token}/m/0`, width: 1, height: 1 }] });
    expect(r2).toMatchObject({ modelKey: "r2", label: "Result 2", media: [{ kind: "video", url: `/s/${created.token}/m/1`, durationS: 5 }] });
    for (const key of ["apiModel", "latencyMs", "estCost", "createdAt", "submittedAt"]) expect(r1, key).not.toHaveProperty(key);
    expect(view.groups[0], "group time follows the timing field").not.toHaveProperty("createdAt");
  });

  it("includes every selected field, failed results and refs as share URLs", async () => {
    const cookie = await login();
    const s = await seedRun(cookie);
    const created = await createShare(cookie, s.tid, { fields: ALL_FIELDS, results: ["m1", "m2", "m3"].map((modelKey) => ({ runId: s.rid, modelKey })) });
    const text = await (await publicGet(`/s/${created.token}`)).text();
    expect(text).not.toContain("COMPILED_TEXT");
    expect(text).not.toContain("REQ_ID_X");
    const view = JSON.parse(text) as { groups: { inputs: Record<string, any>; results: Record<string, any>[] }[] };
    const g = view.groups[0]!;
    expect(g.inputs.prompt).toBe("SECRET_PROMPT a cat");
    expect(g.inputs.negativePrompt).toBe("blurry");
    expect(g.inputs.params).toEqual({ size: "1024*1024", n: 1, seed: 7, promptExtend: false });
    expect(g.inputs.refs).toEqual([{ media: "image", filename: "ref 1.png", bytes: PNG.byteLength, role: "ref", label: "Image 1", url: `/s/${created.token}/m/0` }]);
    expect(g.results[0]).toMatchObject({ modelKey: "m1", label: "Model One", apiModel: "api-one", latencyMs: 1200, estCost: 0.04 });
    expect(g.results[1]).toMatchObject({ modelKey: "m2", submittedAt: "2026-12-22T00:00:01.000Z" });
    // A failed result keeps its error; media outside projects/ is never shared.
    expect(g.results[2]).toMatchObject({ status: "error", error: "boom", media: [] });
    expect(typeof (g as Record<string, unknown>).createdAt).toBe("string");
  });

  it("drops provider error text when the model field is off", async () => {
    const cookie = await login();
    const s = await seedRun(cookie);
    const created = await createShare(cookie, s.tid, { fields: { ...NO_FIELDS, timing: true }, results: [{ runId: s.rid, modelKey: "m3" }] });
    const view = await (await publicGet(`/s/${created.token}`)).json() as { groups: Record<string, any>[] };
    expect(view.groups[0]!.createdAt).toBeTypeOf("string");
    expect(view.groups[0]!.results[0]).toMatchObject({ label: "Result 1", status: "error" });
    expect(view.groups[0]!.results[0]).not.toHaveProperty("error");
  });

  it("serves an inputs-only link from the task's current state", async () => {
    const cookie = await login();
    const s = await seedRun(cookie);
    await api("PATCH", `/api/tasks/${s.tid}`, cookie, { prompt: "current prompt" });
    const created = await createShare(cookie, s.tid, { fields: { ...NO_FIELDS, prompt: true, params: true } });
    const view = await (await publicGet(`/s/${created.token}`)).json() as { groups: { runId: string | null; inputs: Record<string, any>; results: unknown[] }[] };
    expect(view.groups).toHaveLength(1);
    expect(view.groups[0]!.runId).toBeNull();
    expect(view.groups[0]!.inputs.prompt).toBe("current prompt");
    expect(view.groups[0]!.inputs.params).not.toHaveProperty("videoParams");
    expect(view.groups[0]!.results).toEqual([]);
  });

  it("streams snapshot media with Range and rejects other indexes", async () => {
    const cookie = await login();
    const s = await seedRun(cookie);
    const { token } = await createShare(cookie, s.tid, { fields: NO_FIELDS, results: [{ runId: s.rid, modelKey: "m1" }, { runId: s.rid, modelKey: "m2" }] });
    const image = await publicGet(`/s/${token}/m/0`);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG);

    const ranged = await publicGet(`/s/${token}/m/1`, { headers: { range: "bytes=0-3" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe(`bytes 0-3/${MP4.byteLength}`);
    expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(MP4.slice(0, 4));

    const head = await publicGet(`/s/${token}/m/1`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(MP4.byteLength));

    const unknown = await (await publicGet(`/s/${"A".repeat(43)}`)).text();
    for (const bad of [`/s/${token}/m/2`, `/s/${token}/m/01`, `/s/${token}/m/-1`, `/s/${token}/m/x`, `/s/${token}/extra`]) {
      const res = await publicGet(bad);
      expect(res.status, bad).toBe(404);
      expect(await res.text(), bad).toBe(unknown);
    }

    await env.MEDIA.delete(`assets/${s.videoRel}`);
    const gone = await publicGet(`/s/${token}/m/1`);
    expect(gone.status).toBe(410);
    await gone.arrayBuffer();
  });

  it("answers revoked, expired, deleted and malformed tokens with the same 404", async () => {
    const cookie = await login();
    const s = await seedRun(cookie);
    const pick = { fields: NO_FIELDS, results: [{ runId: s.rid, modelKey: "m1" }] };
    const revoked = await createShare(cookie, s.tid, pick);
    const expired = await createShare(cookie, s.tid, pick);
    const unknown = await (await publicGet(`/s/${"B".repeat(43)}`)).text();
    expect(JSON.parse(unknown)).toEqual({ error: "Not found" });

    await api("DELETE", `/api/shares/${revoked.id}`, cookie);
    await env.DB.prepare("UPDATE task_shares SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1).toISOString(), expired.id).run();
    const paths = [
      `/s/${revoked.token}`, `/s/${revoked.token}/m/0`, `/s/${expired.token}`, `/s/${expired.token}/m/0`,
      "/s/abc", `/s/${"a".repeat(44)}`, `/s/${"a".repeat(42)}!`, "/s/",
    ];
    for (const path of paths) {
      const res = await publicGet(path);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).toBe(unknown);
    }

    const live = await createShare(cookie, s.tid, pick);
    await api("DELETE", `/api/tasks/${s.tid}`, cookie);
    expect((await publicGet(`/s/${live.token}`)).status).toBe(404);
  });
});

describe("gate bypass is limited to the share viewer", () => {
  it("serves /?share= and the static allowlist without a session, nothing else", async () => {
    const root = await publicGet("/");
    expect(root.status).toBe(403);
    expect(await root.text()).toContain("gate-card");
    const empty = await publicGet("/?share=");
    expect(empty.status).toBe(403);
    await empty.arrayBuffer();

    // The viewer shell is not part of this worktree's assets in every build; either way the gate is skipped.
    const viewer = await publicGet("/?share=x");
    expect(viewer.status).not.toBe(403);
    expect(viewer.headers.get("x-robots-tag")).toBe("noindex");
    expect(viewer.headers.get("cache-control")).toBe("private, no-store");
    expect(await viewer.text()).not.toContain("gate-card");

    for (const path of ["/styles.css", "/favicon.svg", "/modules/dom-helpers.js", "/modules/modal-dialogs.js"]) {
      const res = await publicGet(path);
      expect(res.status, path).toBe(200);
      await res.arrayBuffer();
    }
    for (const path of ["/app.js", "/modules/api-client.js", "/index.html", "/modules/dom-helpers.js/../app.js"]) {
      const res = await publicGet(path);
      expect(res.status, path).toBe(403);
      await res.arrayBuffer();
    }
    const post = await publicGet("/styles.css", { method: "POST" });
    expect(post.status).toBe(403);
    await post.arrayBuffer();
    expect((await publicGet("/api/projects")).status).toBe(401);
    expect((await publicGet("/files/projects/x.png")).status).toBe(401);
  });
});
