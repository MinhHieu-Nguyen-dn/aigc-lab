/**
 * SPA fallback path rules (pure; shared by the Bun server and the Cloudflare Worker).
 * The shell is answered only for the client route shapes the SPA router understands
 * (url-routes.js); extensionless typos are real 404s. /api, /files and /canvas are never shadowed.
 */
/** Prefixes owned by other handlers or apps; the SPA fallback must never answer for them. */
const NON_SPA_PREFIXES = ["/api", "/files", "/canvas"];

/** Route shapes the SPA router understands (url-routes.js); other paths are real 404s. */
const SPA_ROUTE = /^\/(?:projects\/[^/]+(?:\/tasks\/[^/]+(?:\/runs\/[^/]+)?)?|settings|history|leaderboard|tools\/(?:image-translation|video-translation|transparency|pixel-diff))$/;

/** True when a known extensionless client route should be answered with the SPA shell (index.html). */
export function isSpaPath(pathname: string): boolean {
  if (NON_SPA_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"))) return false;
  const last = pathname.split("/").pop() ?? "";
  if (last.includes(".")) return false;
  const clean = pathname.replace(/\/+$/, "") || "/";
  return clean === "/" || SPA_ROUTE.test(clean);
}
