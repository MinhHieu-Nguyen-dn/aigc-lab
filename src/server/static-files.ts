/**
 * Static file serving:
 *  - `/files/*` -> images/projects/** and images/translations/** only (read-only, traversal-safe;
 *    never the DB or credential files). Single byte ranges are honoured so result videos can seek.
 *  - everything else non-API -> public/ with an index.html fallback for extensionless SPA paths
 *    (deep links such as /projects/:pid/tasks/:tid). /api, /files and /canvas are never shadowed.
 */
import { statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { AppContext } from "./app-context.ts";
import { errorResponse } from "./http-utils.ts";
import { safeResolve } from "./paths.ts";

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function fileResponse(path: string, cache: string, range?: string | null): Response {
  const headers: Record<string, string> = { "cache-control": cache, "x-content-type-options": "nosniff", "accept-ranges": "bytes" };
  const file = Bun.file(path);
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (!m || (!m[1] && !m[2])) return new Response(file, { headers });
  const size = file.size;
  // `bytes=-N` is the last N bytes; `bytes=N-` runs to the end.
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  }
  headers["content-range"] = `bytes ${start}-${end}/${size}`;
  if (file.type) headers["content-type"] = file.type;
  return new Response(file.slice(start, end + 1), { status: 206, headers });
}

const SERVED_ROOTS = ["projects", "translations"];

export function serveImagesFile(ctx: AppContext, subPath: string, range?: string | null): Response {
  const target = safeResolve(ctx.imagesDir, subPath);
  const allowed = !!target && SERVED_ROOTS.some((root) => target.startsWith(resolve(ctx.imagesDir, root) + sep));
  if (!target || !allowed || !isFile(target)) return errorResponse(404, "File not found");
  return fileResponse(target, "private, max-age=3600", range);
}

/** Prefixes owned by other handlers or apps; the SPA fallback must never answer for them. */
const NON_SPA_PREFIXES = ["/api", "/files", "/canvas"];

/** Route shapes the SPA router understands (url-routes.js); other paths are real 404s. */
const SPA_ROUTE = /^\/(?:projects\/[^/]+(?:\/tasks\/[^/]+(?:\/runs\/[^/]+)?)?|settings|history|leaderboard|tools\/(?:image-translation|video-translation))$/;

/** True when a known extensionless client route should be answered with the SPA shell (index.html). */
export function isSpaPath(pathname: string): boolean {
  if (NON_SPA_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"))) return false;
  const last = pathname.split("/").pop() ?? "";
  if (last.includes(".")) return false;
  const clean = pathname.replace(/\/+$/, "") || "/";
  return clean === "/" || SPA_ROUTE.test(clean);
}

export function servePublic(ctx: AppContext, pathname: string): Response {
  const target = safeResolve(ctx.publicDir, pathname === "/" ? "index.html" : pathname);
  if (target && isFile(target)) return fileResponse(target, "no-cache");
  const index = join(ctx.publicDir, "index.html");
  if (isSpaPath(pathname) && isFile(index)) return fileResponse(index, "no-cache");
  return errorResponse(404, "Not found");
}
