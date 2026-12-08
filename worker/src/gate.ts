/**
 * Password gate for the whole site (pages, assets and API): expiring HMAC session cookie,
 * timing-safe password compare, per-IP login throttle, POST /__auth login form and /__logout.
 * API/data paths get 401 JSON; everything else gets the login page. The page template and
 * redirect validation live in gate-page.ts; token math in gate-session.ts.
 */
import { errorResponse } from "./lib/http.ts";
import { gatePage, safeNext } from "./gate-page.ts";
import { COOKIE, SESSION_MAX_AGE_S, getCookie, mintSessionToken, passwordMatches, verifySessionToken } from "./gate-session.ts";
import { clearLoginFailures, isLoginLocked, recordLoginFailure } from "./gate-throttle.ts";

const WRONG_PASSWORD = "Incorrect password. Please try again.";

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

  if (url.pathname === "/__auth" && req.method === "POST") {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return gatePage("Invalid login request.", "/");
    }
    const given = String(form.get("password") ?? "");
    const next = safeNext(form.get("next"));
    const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
    // Locked IPs get the same page as a wrong password: no lockout oracle, no guessing.
    if (await isLoginLocked(env.DB, ip)) return gatePage(WRONG_PASSWORD, next);
    if (!given || !(await passwordMatches(given, password))) {
      await recordLoginFailure(env.DB, ip);
      return gatePage(WRONG_PASSWORD, next);
    }
    await clearLoginFailures(env.DB, ip);
    return new Response(null, {
      status: 302,
      headers: { location: next, "set-cookie": `${COOKIE}=${await mintSessionToken(password)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_S}` },
    });
  }

  if (await verifySessionToken(password, getCookie(req, COOKIE))) return null;
  return isDataPath(url.pathname) ? errorResponse(401, "Authentication required") : gatePage("", url.pathname + url.search);
}
