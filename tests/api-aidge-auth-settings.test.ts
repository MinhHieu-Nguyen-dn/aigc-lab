/** API tests: Aidge key storage (0600, masking, env fallback), probe outcomes and auth-mode detection. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { startMockAidge, type MockAidge } from "../scripts/mock-aidge.ts";
import { createAidgeHarness, MOCK_AIDGE_GOOD_KEY, saveAidgeKey, type AidgeHarness } from "./helpers/aidge-test-helpers.ts";

let h: AidgeHarness;
let fallbackOnly: MockAidge;
beforeAll(async () => {
  h = await createAidgeHarness();
  fallbackOnly = startMockAidge({ port: 0, authModes: ["acs-bearer"] });
});
afterAll(async () => {
  fallbackOnly.stop();
  await h.close();
});

describe("aidge auth settings", () => {
  test("GET without anything configured -> default endpoint, no key", async () => {
    const res = await h.api("GET", "/api/aidge/credentials");
    expect(res.data).toEqual({ endpoint: "https://aidge.ap-southeast-1.aliyuncs.com", apiKeyMasked: "", hasKey: false, source: "none", authMode: "authorization-bearer" });
  });

  test("PUT saves with mode 600, masks the key and probes ok with Authorization: Bearer", async () => {
    h.aidge.requests.length = 0;
    const res = await saveAidgeKey(h);
    expect(res.status).toBe(200);
    expect(res.data.saved).toBe(true);
    expect(res.data.credentials).toEqual({ endpoint: h.aidge.url, apiKeyMasked: "****-key", hasKey: true, source: "stored", authMode: "authorization-bearer" });
    expect(res.data.test).toMatchObject({ ok: true, kind: "ok", httpStatus: 200, authMode: "authorization-bearer", message: "API key accepted" });
    expect(statSync(join(h.imagesDir, "aidge-credentials.json")).mode & 0o777).toBe(0o600);
    const [probe] = h.aidge.requests;
    expect(probe.action).toBe("QueryAsyncTaskResult");
    expect(probe.authMode).toBe("authorization-bearer");
    expect(probe.params.TaskId).toStartWith("probe-");
    expect(probe.headers["x-acs-version"]).toBe("2026-04-28");
    expect(probe.headers["x-acs-date"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(probe.headers["x-acs-signature-nonce"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(probe.headers["content-type"]).toBe("application/x-www-form-urlencoded");
  });

  test("probe falls back to x-acs-bearer-token and PUT persists that mode", async () => {
    const test1 = await h.api("POST", "/api/aidge/credentials/test", { endpoint: fallbackOnly.url, apiKey: MOCK_AIDGE_GOOD_KEY });
    expect(test1.data).toMatchObject({ ok: true, kind: "ok", authMode: "acs-bearer" });
    expect(fallbackOnly.requests.map((r) => [r.authMode, r.status])).toEqual([["authorization-bearer", 401], ["acs-bearer", 200]]);
    const put = await h.api("PUT", "/api/aidge/credentials", { endpoint: fallbackOnly.url, apiKey: MOCK_AIDGE_GOOD_KEY });
    expect(put.data.credentials.authMode).toBe("acs-bearer");
    // Saved mode is tried first next time.
    fallbackOnly.requests.length = 0;
    expect((await h.api("POST", "/api/aidge/credentials/test", {})).data.kind).toBe("ok");
    expect(fallbackOnly.requests.map((r) => r.authMode)).toEqual(["acs-bearer"]);
    await saveAidgeKey(h);
  });

  test("bad key -> invalid_key after trying both modes", async () => {
    h.aidge.requests.length = 0;
    const res = await h.api("POST", "/api/aidge/credentials/test", { apiKey: "wrong-aidge-key-123456" });
    expect(res.data).toMatchObject({ ok: false, kind: "invalid_key", httpStatus: 401 });
    expect(h.aidge.requests).toHaveLength(2);
  });

  test("closed port -> unreachable", async () => {
    const res = await h.api("POST", "/api/aidge/credentials/test", { endpoint: "http://127.0.0.1:1", apiKey: MOCK_AIDGE_GOOD_KEY });
    expect(res.data).toMatchObject({ ok: false, kind: "unreachable" });
  });

  test("stored key is never sent to another host", async () => {
    const test1 = await h.api("POST", "/api/aidge/credentials/test", { endpoint: "http://127.0.0.2:9" });
    expect(test1.data).toMatchObject({ ok: false, kind: "invalid_key" });
    expect(test1.data.message).toContain("different host");
    const put = await h.api("PUT", "/api/aidge/credentials", { endpoint: "http://127.0.0.2:9" });
    expect(put.status).toBe(400);
  });

  test("PUT without apiKey keeps the stored key; invalid endpoint -> 400", async () => {
    const res = await h.api("PUT", "/api/aidge/credentials", { endpoint: h.aidge.url, apiKey: "" });
    expect(res.data.credentials.hasKey).toBe(true);
    expect(res.data.test.kind).toBe("ok");
    expect((await h.api("PUT", "/api/aidge/credentials", { endpoint: "ftp://x" })).status).toBe(400);
    expect((await h.api("PUT", "/api/aidge/credentials", { apiKey: 42 })).status).toBe(400);
  });

  test("DELETE removes the file; env AIDGE_API_KEY / AIDGE_ENDPOINT are the fallback", async () => {
    const del = await h.api("DELETE", "/api/aidge/credentials");
    expect(del.data).toMatchObject({ hasKey: false, source: "none" });
    expect(existsSync(join(h.imagesDir, "aidge-credentials.json"))).toBe(false);
    process.env.AIDGE_API_KEY = MOCK_AIDGE_GOOD_KEY;
    process.env.AIDGE_ENDPOINT = h.aidge.url;
    try {
      const view = await h.api("GET", "/api/aidge/credentials");
      expect(view.data).toEqual({ endpoint: h.aidge.url, apiKeyMasked: "****-key", hasKey: true, source: "env", authMode: "authorization-bearer" });
      expect((await h.api("POST", "/api/aidge/credentials/test", {})).data.kind).toBe("ok");
    } finally {
      delete process.env.AIDGE_API_KEY;
      delete process.env.AIDGE_ENDPOINT;
    }
  });

  test("env AIDGE_API_KEY is never sent to an endpoint other than the env/default one", async () => {
    await h.api("DELETE", "/api/aidge/credentials");
    process.env.AIDGE_API_KEY = MOCK_AIDGE_GOOD_KEY;
    process.env.AIDGE_ENDPOINT = h.aidge.url;
    fallbackOnly.requests.length = 0;
    try {
      const save = await h.api("PUT", "/api/aidge/credentials", { endpoint: fallbackOnly.url });
      expect(save.status).toBe(400);
      const test = await h.api("POST", "/api/aidge/credentials/test", { endpoint: fallbackOnly.url });
      expect(test.data.kind).toBe("invalid_key");
      expect(fallbackOnly.requests.length).toBe(0); // the foreign host was never contacted
    } finally {
      delete process.env.AIDGE_API_KEY;
      delete process.env.AIDGE_ENDPOINT;
    }
  });

  test("no response ever contained the API key", () => {
    for (const body of h.responses) {
      expect(body).not.toContain(MOCK_AIDGE_GOOD_KEY);
      expect(body).not.toContain("wrong-aidge-key-123456");
    }
  });
});
