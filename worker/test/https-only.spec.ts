/** Plain HTTP is redirected before the gate; HTTPS responses pin the browser to HTTPS. */
import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { httpsRedirect } from "../src/lib/https-only.ts";
import { login, PASSWORD } from "./helpers.ts";

const HSTS = "max-age=31536000";

describe("HTTPS only", () => {
  it("redirects plain HTTP to the same path and query on HTTPS", async () => {
    for (const path of ["/", "/app.js", "/api/capabilities?x=1&y=%20"]) {
      const res = await SELF.fetch(`http://example.com${path}`, { redirect: "manual" });
      expect(res.status).toBe(308);
      expect(res.headers.get("location")).toBe(`https://example.com${path}`);
      expect(await res.text()).toBe("");
    }
  });

  it("does not process a password sent over plain HTTP", async () => {
    for (const password of [PASSWORD, "wrong-password"]) {
      const form = new FormData();
      form.set("password", password);
      const res = await SELF.fetch("http://example.com/__auth", { method: "POST", body: form, redirect: "manual" });
      expect(res.status).toBe(308);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    const failures = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts").first<{ n: number }>();
    expect(failures?.n).toBe(0);
  });

  it("sends HSTS on the login page, assets and API responses", async () => {
    const cookie = await login();
    for (const [path, headers] of [["/", {}], ["/app.js", { cookie }], ["/api/capabilities", { cookie }], ["/api/capabilities", {}]] as const) {
      const res = await SELF.fetch(`https://example.com${path}`, { headers });
      expect(res.headers.get("strict-transport-security"), path).toBe(HSTS);
    }
  });

  it("redirects an alternate HTTP port to the default HTTPS port", () => {
    const res = httpsRedirect(new URL("http://example.com:8080/a?b=1"));
    expect(res?.headers.get("location")).toBe("https://example.com/a?b=1");
  });

  it("leaves loopback development on plain HTTP", () => {
    for (const origin of ["http://localhost:8787", "http://127.0.0.1:8787", "http://[::1]:8787"]) {
      expect(httpsRedirect(new URL(`${origin}/`))).toBeNull();
    }
    expect(httpsRedirect(new URL("http://localhost.example.com/"))?.status).toBe(308);
  });
});
