/** Shared test helpers: login through the gate and authenticated JSON calls. */
import { SELF } from "cloudflare:test";

export const PASSWORD = "test-password";

/** Logs in through POST /__auth and returns the cookie header value. */
export async function login(password = PASSWORD): Promise<string> {
  const form = new FormData();
  form.set("password", password);
  const res = await SELF.fetch("https://example.com/__auth", { method: "POST", body: form, redirect: "manual" });
  if (res.status !== 302) throw new Error(`login failed: ${res.status}`);
  const cookie = res.headers.get("set-cookie");
  if (!cookie) throw new Error("login set no cookie");
  return cookie.split(";")[0]!;
}

export async function api(method: string, path: string, cookie: string, body?: unknown): Promise<Response> {
  return SELF.fetch(`https://example.com${path}`, {
    method,
    headers: { cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
