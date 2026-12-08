/** Gate injection regressions: replacement-pattern XSS, HTML escaping and redirect validation. */
import { SELF } from "cloudflare:test";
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
