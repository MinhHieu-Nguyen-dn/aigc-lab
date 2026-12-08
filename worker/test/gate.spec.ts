/** Gate injection regressions: replacement-pattern XSS, HTML escaping and redirect validation. */
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { escapeHtml, safeNext } from "../src/gate-page.ts";
import { PASSWORD } from "./helpers.ts";

async function postAuth(fields: Record<string, string>, ip = "203.0.113.10"): Promise<Response> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return SELF.fetch("https://example.com/__auth", { method: "POST", body: form, redirect: "manual", headers: { "cf-connecting-ip": ip } });
}

describe("gate XSS", () => {
  it("never reflects raw attacker HTML for replacement-pattern next values", async () => {
    const payloads = [
      "/$'<img src=x onerror=alert(1)>",
      "/$&<img src=x onerror=alert(1)>",
      "/$`<img src=x onerror=alert(1)>",
      '/"><script>alert(1)</script>',
      "/' onclick='alert(1)",
    ];
    for (const next of payloads) {
      const res = await postAuth({ password: "wrong", next });
      expect(res.status).toBe(403);
      const html = await res.text();
      expect(html, next).not.toContain("<img");
      expect(html, next).not.toContain("<script>alert");
      // The template must appear exactly once: replacement patterns would duplicate its suffix.
      expect(html.split("</html>").length - 1, next).toBe(1);
      expect(html.split("gate-card").length - 1, next).toBe(2); // one css rule + one class, no injected copy
      expect(html, next).toContain(`value="${escapeHtml(safeNext(next))}"`);
    }
  });

  it("escapes the five HTML-significant characters", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });

  it("keeps the hidden input intact for a $' payload (GET variant too)", async () => {
    const res = await SELF.fetch("https://example.com/$%27%3Cimg%20src=x%3E");
    expect(res.status).toBe(403);
    const html = await res.text();
    expect(html).not.toContain("<img");
    expect(html).toMatch(/name="next" value="\/[^"]*">/);
  });
});

describe("post-login redirect validation", () => {
  it("rejects protocol-relative, backslash and control-character targets", () => {
    for (const bad of ["//evil.com", "/\\evil.com", "\\\\evil.com", "https://evil.com", "/a\u0000b", "/a\nb", "/a\u007fb", "/x\\y", "", "/", "x"]) {
      const expected = bad === "/" ? "/" : bad.startsWith("/") && !bad.startsWith("//") && !/[\\\u0000-\u001f\u007f]/.test(bad) ? bad : "/";
      expect(safeNext(bad), JSON.stringify(bad)).toBe(expected);
    }
    expect(safeNext("/history?model=x")).toBe("/history?model=x");
    expect(safeNext("/" + "a".repeat(3000))).toBe("/");
    expect(safeNext(null)).toBe("/");
  });

  it("never redirects off-site even with the right password", async () => {
    for (const next of ["//evil.com", "/\\evil.com", "/\tjavascript:alert(1)"]) {
      const res = await postAuth({ password: PASSWORD, next }, "203.0.113.11");
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/");
    }
    const ok = await postAuth({ password: PASSWORD, next: "/history" }, "203.0.113.11");
    expect(ok.headers.get("location")).toBe("/history");
  });
});

describe("session expiry", () => {
  const encoder = new TextEncoder();
  const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  async function tokenFor(issuedAt: number, password = PASSWORD): Promise<string> {
    const key = await crypto.subtle.importKey("raw", encoder.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return `${issuedAt}.${hex(await crypto.subtle.sign("HMAC", key, encoder.encode(`aigc-auth.v1.${issuedAt}`)))}`;
  }

  it("rejects expired, future-dated, tampered and foreign-password tokens", async () => {
    const cases = [
      await tokenFor(Date.now() - 8 * 24 * 3600_000),          // older than 7 days
      await tokenFor(Date.now() + 3600_000),                   // issued in the future
      await (async () => { const t = await tokenFor(Date.now()); return t.slice(0, -1) + (t.endsWith("0") ? "1" : "0"); })(), // tampered MAC
      await tokenFor(Date.now(), "another-password"),          // signed with a different password
      "garbage",
    ];
    for (const token of cases) {
      const res = await SELF.fetch("https://example.com/api/projects", { headers: { cookie: `aigc_auth=${token}` } });
      expect(res.status, token.slice(0, 24)).toBe(401);
    }
    const fresh = await tokenFor(Date.now() - 6 * 24 * 3600_000); // 6 days old: still valid
    const ok = await SELF.fetch("https://example.com/api/projects", { headers: { cookie: `aigc_auth=${fresh}` } });
    expect(ok.status).toBe(200);
  });

  it("sets a 7-day Max-Age on login", async () => {
    const res = await postAuth({ password: PASSWORD }, "203.0.113.12");
    expect(res.headers.get("set-cookie")).toContain(`Max-Age=${7 * 24 * 3600}`);
  });
});

describe("login throttle", () => {
  it("locks an IP after 10 failures and answers identically to a wrong password", async () => {
    const ip = "203.0.113.99";
    let lastWrong = "";
    for (let i = 0; i < 10; i++) {
      const res = await postAuth({ password: "wrong", next: "/" }, ip);
      expect(res.status).toBe(403);
      lastWrong = await res.text();
    }
    // Even the RIGHT password is refused while locked, with the same page body.
    const locked = await postAuth({ password: PASSWORD, next: "/" }, ip);
    expect(locked.status).toBe(403);
    expect(await locked.text()).toBe(lastWrong);
    // Another IP is unaffected.
    const other = await postAuth({ password: PASSWORD }, "203.0.113.100");
    expect(other.status).toBe(302);
  });

  it("counts parallel wrong attempts atomically and locks the IP within one window", async () => {
    const ip = "203.0.113.102";
    const attempts = 15;
    const responses = await Promise.all(Array.from({ length: attempts }, () => postAuth({ password: "wrong" }, ip)));
    expect(responses.every((r) => r.status === 403)).toBe(true);
    const row = await env.DB.prepare("SELECT failures, locked_until FROM login_attempts WHERE ip = ?").bind(ip)
      .first<{ failures: number; locked_until: string | null }>();
    // Every burst guess is counted (10 locks); a read-modify-write race would land near 1.
    expect(row!.failures).toBeGreaterThanOrEqual(10);
    expect(row!.failures).toBeLessThanOrEqual(attempts);
    expect(row!.locked_until).not.toBeNull();
    expect(Date.parse(row!.locked_until!)).toBeGreaterThan(Date.now());
    // Locked: even the right password is refused for this IP.
    expect((await postAuth({ password: PASSWORD }, ip)).status).toBe(403);
  });

  it("an expired window resets the counter to a single failure", async () => {
    const ip = "203.0.113.103";
    for (let i = 0; i < 9; i++) await postAuth({ password: "wrong" }, ip);
    await env.DB.prepare("UPDATE login_attempts SET window_start = ?, locked_until = NULL WHERE ip = ?")
      .bind(new Date(Date.now() - 16 * 60_000).toISOString(), ip).run();
    await postAuth({ password: "wrong" }, ip);
    const row = await env.DB.prepare("SELECT failures, locked_until FROM login_attempts WHERE ip = ?").bind(ip)
      .first<{ failures: number; locked_until: string | null }>();
    expect(row!.failures).toBe(1);
    expect(row!.locked_until).toBeNull();
  });

  it("a successful login clears the failure counter", async () => {
    const ip = "203.0.113.101";
    for (let i = 0; i < 9; i++) await postAuth({ password: "wrong" }, ip);
    expect((await postAuth({ password: PASSWORD }, ip)).status).toBe(302);
    for (let i = 0; i < 9; i++) await postAuth({ password: "wrong" }, ip);
    expect((await postAuth({ password: PASSWORD }, ip)).status).toBe(302);
  });
});
