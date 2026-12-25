/** Gate, SPA routing, project/task CRUD and catalog on the real workerd runtime. */
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api, login } from "./helpers.ts";

describe("password gate", () => {
  it("blocks pages with the login form and API with 401", async () => {
    const page = await SELF.fetch("https://example.com/");
    expect(page.status).toBe(403);
    expect(await page.text()).toContain("Enter password");
    const res = await SELF.fetch("https://example.com/api/projects");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("rejects a wrong password and accepts the right one", async () => {
    const form = new FormData();
    form.set("password", "wrong");
    const bad = await SELF.fetch("https://example.com/__auth", { method: "POST", body: form, redirect: "manual" });
    expect(bad.status).toBe(403);
    const cookie = await login();
    expect(cookie).toMatch(/^aigc_auth=\d+\.[0-9a-f]{64}$/);
    const ok = await SELF.fetch("https://example.com/", { headers: { cookie } });
    expect(ok.status).toBe(200);
  });

  it("logout clears the cookie", async () => {
    const res = await SELF.fetch("https://example.com/__logout", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

describe("SPA routing", () => {
  it("serves the shell for deep links and real assets for files", async () => {
    const cookie = await login();
    for (const path of ["/history", "/leaderboard", "/settings", "/tools/image-translation", "/projects/p_x/tasks/t_y/runs/r_z"]) {
      const res = await SELF.fetch(`https://example.com${path}`, { headers: { cookie } });
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toContain("text/html");
    }
    const js = await SELF.fetch("https://example.com/modules/app-state.js", { headers: { cookie } });
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    const missing = await SELF.fetch("https://example.com/api/nope", { headers: { cookie } });
    expect(missing.status).toBe(404);
  });

  it("answers the shell only for real client route shapes; typos are JSON 404s", async () => {
    const cookie = await login();
    for (const path of ["/history/", "/projects/p_x/", "/projects/p_x/tasks/t_y"]) {
      const res = await SELF.fetch(`https://example.com${path}`, { headers: { cookie } });
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toContain("text/html");
    }
    for (const path of ["/some-typo", "/nope/deep", "/settings/extra", "/tools/unknown", "/projects", "/projekts/p_x", "/projects/p/tasks/t/runs/r/extra"]) {
      const res = await SELF.fetch(`https://example.com${path}`, { headers: { cookie } });
      expect(res.status, path).toBe(404);
      expect(res.headers.get("content-type"), path).toContain("application/json");
    }
  });
});

describe("projects, tasks, catalog", () => {
  it("CRUD round-trips with the Bun JSON shapes", async () => {
    const cookie = await login();
    const created = await api("POST", "/api/projects", cookie, { name: "Demo" });
    expect(created.status).toBe(201);
    const project = await created.json() as { id: string; name: string };
    expect(project.id).toMatch(/^p_/);

    const taskRes = await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "Task", kind: "image" });
    expect(taskRes.status).toBe(201);
    const task = await taskRes.json() as { id: string; kind: string; models: string[]; refs: unknown[] };
    expect(task.kind).toBe("image");
    expect(task.models.length).toBe(1);
    expect(task.refs).toEqual([]);

    const patch = await api("PATCH", `/api/tasks/${task.id}`, cookie, { prompt: "a cat", n: 2 });
    expect(patch.status).toBe(200);
    expect((await patch.json() as { prompt: string; n: number }).prompt).toBe("a cat");

    const catalog = await (await api("GET", "/api/catalog", cookie)).json() as { models: unknown[] };
    expect(catalog.models.length).toBeGreaterThan(0);
    const bad = await api("PUT", "/api/catalog", cookie, { models: [] });
    expect(bad.status).toBe(400);

    const caps = await (await api("GET", "/api/capabilities", cookie)).json();
    expect(caps).toEqual({ deployment: "workers", runDriver: "client", credentialsManaged: true, historyZip: "client", refUpload: "raw", taskShare: true, projectShare: true, shareContentEdit: true, slowDownEdit: true, translationUpload: "raw", translationUploadMaxMb: { image: 10, video: 100 } });

    const del = await api("DELETE", `/api/projects/${project.id}`, cookie);
    expect(del.status).toBe(200);
    expect((await api("GET", `/api/tasks/${task.id}`, cookie)).status).toBe(404);
  });

  it("credentials are managed and never returned", async () => {
    const cookie = await login();
    const view = await (await api("GET", "/api/credentials", cookie)).json() as { managed: boolean; global: { hasKey: boolean; apiKeyMasked: string } };
    expect(view.managed).toBe(true);
    expect(view.global.hasKey).toBe(true);
    expect(JSON.stringify(view)).not.toContain("sk-test-key");
    const put = await api("PUT", "/api/credentials", cookie, { endpoint: "https://x", apiKey: "y" });
    expect(put.status).toBe(400);
  });
});

describe("JSON body cap", () => {
  it("refuses oversized JSON bodies with 413 instead of buffering them", async () => {
    const cookie = await login();
    const huge = JSON.stringify({ name: "x".repeat(3 * 1024 * 1024) });
    const res = await SELF.fetch("https://example.com/api/projects", {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: huge,
    });
    expect(res.status).toBe(413);
    expect((await res.json() as { error: string }).error).toContain("larger than 2 MB");
    // A normal body still round-trips.
    const ok = await api("POST", "/api/projects", cookie, { name: "Small" });
    expect(ok.status).toBe(201);
  });
});
