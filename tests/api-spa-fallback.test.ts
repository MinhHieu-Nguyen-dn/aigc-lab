/**
 * SPA fallback: extensionless deep links get the index.html shell so path-based client routes
 * survive a reload, while API, file and asset misses keep their real 404s.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHarness, type Harness } from "./helpers/test-harness.ts";

let h: Harness;
const get = (path: string) => fetch(h.app.url + path);

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

describe("SPA fallback", () => {
  test("deep links return index.html", async () => {
    for (const path of ["/projects/p_1/tasks/t_2/runs/run_3", "/settings", "/tools/video-translation", "/tools/transparency", "/tools/pixel-diff", "/projects/p_1/"]) {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain("text/html");
      expect(await res.text()).toContain("<title>studio</title>");
    }
  });

  test("paths outside the client route shapes are real 404s", async () => {
    for (const path of ["/projekts/p_1", "/settings/extra", "/tools/unknown", "/projects", "/projects/p_1/tasks/t_2/runs/r_3/extra", "/some-typo"]) {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type") ?? "").toContain("application/json");
    }
  });

  test("unknown API paths stay JSON 404s", async () => {
    const res = await get("/api/unknown");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type") ?? "").toContain("application/json");
    expect(await res.json()).toEqual({ error: "Not found" });
  });

  test("missing files with an extension are 404, existing assets are served", async () => {
    const missing = await get("/modules/missing-module.js");
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toBe("Not found");

    writeFileSync(join(h.publicDir, "app.js"), "console.log('ok');");
    const asset = await get("/app.js");
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("console.log('ok');");
  });

  test("/files and /canvas are not shadowed by the shell", async () => {
    expect((await get("/files/projects/nope")).status).toBe(404);
    for (const path of ["/canvas", "/canvas/", "/canvas/boards/b_1"]) {
      const res = await get(path);
      expect(await res.text()).not.toContain("<title>studio</title>");
    }
    mkdirSync(join(h.publicDir, "canvas"), { recursive: true });
    writeFileSync(join(h.publicDir, "canvas", "canvas.css"), "body{}");
    expect((await get("/canvas/canvas.css")).status).toBe(200);
  });

  test("non-GET methods on deep links are rejected", async () => {
    const res = await fetch(h.app.url + "/projects/p_1", { method: "POST" });
    expect(res.status).toBe(405);
  });
});
