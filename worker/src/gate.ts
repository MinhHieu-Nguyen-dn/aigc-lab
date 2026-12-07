/**
 * Password gate for the whole site (pages, assets and API), modeled on the WonderClip
 * Pages middleware: SHA-256 derived cookie token, timing-safe compare, POST /__auth login
 * form and /__logout. API/data paths get 401 JSON; everything else gets the login page.
 */
import { errorResponse } from "./lib/http.ts";

const COOKIE = "aigc_auth";
const MAX_AGE = 86400;

const GATE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Image Model Lab — Access</title>
<style>
:root { --bg:#0a0c11; --accent:#4f8cff; --text:#e9ecf3; --muted:#8b9bb4; --border:rgba(255,255,255,0.08); }
* { margin:0; padding:0; box-sizing:border-box; }
body { background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
  min-height:100vh; display:flex; align-items:center; justify-content:center; -webkit-font-smoothing:antialiased; }
.gate-card { background:linear-gradient(180deg,rgba(79,140,255,0.05) 0%,rgba(255,255,255,0.02) 100%);
  border:1px solid var(--border); border-radius:14px; padding:48px 40px; width:100%; max-width:400px; text-align:center; }
.gate-title { font-size:22px; font-weight:700; letter-spacing:-0.02em; margin-bottom:6px; }
.gate-subtitle { font-size:14px; color:var(--muted); margin-bottom:32px; }
.gate-form { display:flex; flex-direction:column; gap:12px; }
.gate-input { width:100%; padding:14px 16px; background:rgba(255,255,255,0.04); border:1px solid var(--border);
  border-radius:10px; color:var(--text); font-size:15px; outline:none; }
.gate-input:focus { border-color:var(--accent); }
.gate-btn { width:100%; padding:14px 16px; background:var(--accent); color:#fff; border:none; border-radius:10px;
  font-size:15px; font-weight:600; cursor:pointer; }
.gate-btn:hover { opacity:0.9; }
.gate-error { color:#ff5d5d; font-size:13px; margin-top:4px; min-height:18px; }
.gate-footer { margin-top:24px; font-size:12px; color:var(--muted); opacity:0.6; }
</style>
</head>
<body>
<div class="gate-card">
  <div class="gate-title">Image Model Lab</div>
  <div class="gate-subtitle">Enter password to access the studio</div>
  <form class="gate-form" method="POST" action="/__auth">
    <input type="hidden" name="next" value="__NEXT__">
    <input class="gate-input" type="password" name="password" placeholder="Password" autofocus required>
    <button class="gate-btn" type="submit">Enter</button>
    <div class="gate-error">__ERROR__</div>
  </form>
  <div class="gate-footer">Restricted access · Authorized personnel only</div>
</div>
</body>
</html>`;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function getCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie") || "";
  const match = header.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"));
  return match ? match[1]! : null;
}

/** Only same-site absolute paths are honored as post-login redirects. */
function safeNext(value: unknown): string {
  const s = typeof value === "string" ? value : "";
  return s.startsWith("/") && !s.startsWith("//") ? s : "/";
}

function gatePage(error: string, next: string): Response {
  const html = GATE_HTML.replace("__ERROR__", error).replace("__NEXT__", next.replace(/"/g, "&quot;"));
  return new Response(html, { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

/** Paths whose unauthenticated answer is JSON (the SPA and canvas fetch them). */
function isDataPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/")
    || pathname.startsWith("/files/")
    || pathname.startsWith("/canvas/proxy/") || pathname.startsWith("/canvas/local/")
    || pathname.startsWith("/canvas/api/") || pathname.startsWith("/canvas/output/");
}

/**
 * Returns a Response when the request must stop here (login, logout or the gate itself);
 * null means the caller may proceed. The password secret is never logged or returned.
 */
export async function gateResponse(req: Request, env: Env, url: URL): Promise<Response | null> {
  const password = env.ACCESS_PASSWORD ?? "";
  if (url.pathname === "/__logout") {
    return new Response(null, { status: 302, headers: { location: "/", "set-cookie": `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0` } });
  }
  if (!password) return isDataPath(url.pathname) ? errorResponse(503, "Access password is not configured on the server") : gatePage("Access is not configured yet.", "/");
  const expected = await sha256Hex(password);

  if (url.pathname === "/__auth" && req.method === "POST") {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return gatePage("Invalid login request.", "/");
    }
    const given = String(form.get("password") ?? "");
    const next = safeNext(form.get("next"));
    if (!given || !timingSafeEqual(await sha256Hex(given), expected)) {
      return gatePage("Incorrect password. Please try again.", next);
    }
    return new Response(null, {
      status: 302,
      headers: { location: next, "set-cookie": `${COOKIE}=${expected}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}` },
    });
  }

  if (timingSafeEqual(getCookie(req, COOKIE) || "", expected)) return null;
  return isDataPath(url.pathname) ? errorResponse(401, "Authentication required") : gatePage("", url.pathname + url.search);
}
