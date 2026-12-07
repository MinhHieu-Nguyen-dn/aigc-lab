/** SPA fallback path rules (pure; shared by the Bun server and the Cloudflare Worker). */
/** Prefixes owned by other handlers or apps; the SPA fallback must never answer for them. */
const NON_SPA_PREFIXES = ["/api", "/files", "/canvas"];

/** True when an extensionless path should be answered with the SPA shell (index.html). */
export function isSpaPath(pathname: string): boolean {
  if (NON_SPA_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"))) return false;
  const last = pathname.split("/").pop() ?? "";
  return !last.includes(".");
}

