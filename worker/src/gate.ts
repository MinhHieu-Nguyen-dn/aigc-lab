/**
 * Password gate for the whole site (pages, assets and API), modeled on the WonderClip
 * Pages middleware: SHA-256 derived cookie token, timing-safe compare, POST /__auth login
 * form and /__logout. API/data paths get 401 JSON; everything else gets the login page.
 */
import { errorResponse } from "./lib/http.ts";
import { gatePage, safeNext } from "./gate-page.ts";

const COOKIE = "aigc_auth";
const MAX_AGE = 86400;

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
