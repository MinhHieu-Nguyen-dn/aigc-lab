/**
 * Public (no login) surface of task and project share links, routed before the password gate:
 *   GET /s/<token>            the snapshot as JSON, asset indexes turned into /s/<token>/m/<n> URLs
 *                             (v1: one task; v2: a project with several task sections)
 *   GET|HEAD /s/<token>/m/<n> one snapshot asset streamed from R2 (Range supported)
 *   GET /?share=<token>       the static share viewer page (token checked by the viewer's fetch)
 *   a fixed allowlist of static files the viewer needs.
 * Every bad, unknown, revoked or expired token or index answers the same 404 body.
 */
import { errorResponse, json } from "./http.ts";
import { assetKey, serveR2 } from "./r2.ts";
import { expiredAssetResponse } from "./files.ts";
import type { AnyShareSnapshot, ShareGroup, ShareMedia, ShareRef, ShareTaskSection } from "./task-share-snapshot.ts";
import { findActiveShare } from "../store/task-shares.ts";
import { findActiveProjectShare } from "../store/project-shares.ts";
import type { WorkerContext } from "../context.ts";

const SHARE_PREFIX = "/s/";
const VIEWER_PAGE = "/share-view/index.html";
const PUBLIC_STATIC_PREFIX = "/share-view/";
const PUBLIC_STATIC_FILES = new Set([
  "/modules/dom-helpers.js", "/modules/format-helpers.js", "/modules/media-lightbox.js", "/modules/modal-dialogs.js",
  "/favicon.svg", "/styles.css",
]);
const VIEW_PATH = /^([^/]+)$/;
const MEDIA_PATH = /^([^/]+)\/m\/(0|[1-9][0-9]{0,5})$/;

const isReadMethod = (req: Request): boolean => req.method === "GET" || req.method === "HEAD";
const notFound = (): Response => errorResponse(404, "Not found");

/** A share link is a bearer secret: keep it out of caches, referrers and search indexes. */
function privateShareHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("cache-control", "private, no-store");
  out.headers.set("referrer-policy", "no-referrer");
  out.headers.set("x-robots-tag", "noindex");
  return out;
}

export const isSharePublicPath = (pathname: string): boolean => pathname.startsWith(SHARE_PREFIX);

export const isShareViewerRequest = (req: Request, url: URL): boolean =>
  url.pathname === "/" && isReadMethod(req) && !!url.searchParams.get("share");

export const isPublicStaticRequest = (req: Request, url: URL): boolean =>
  isReadMethod(req) && (url.pathname.startsWith(PUBLIC_STATIC_PREFIX) || PUBLIC_STATIC_FILES.has(url.pathname));

/** Snapshot minus the internal asset table; each asset index becomes a public media URL. */
export function toPublicShareView(snapshot: AnyShareSnapshot, token: string, expiresAt: string): Record<string, unknown> {
  const urlFor = (asset: number | undefined): { url?: string } =>
    asset !== undefined && asset >= 0 && asset < snapshot.assets.length ? { url: `${SHARE_PREFIX}${token}/m/${asset}` } : {};
  const ref = ({ asset, ...rest }: ShareRef) => ({ ...rest, ...urlFor(asset) });
  const media = ({ asset, ...rest }: ShareMedia) => ({ ...rest, ...urlFor(asset) });
  const groups = (list: ShareGroup[]) => list.map((g) => ({
    ...g,
    inputs: { ...g.inputs, ...(g.inputs.refs ? { refs: g.inputs.refs.map(ref) } : {}) },
    results: g.results.map((r) => ({ ...r, media: r.media.map(media) })),
  }));
  const section = (t: ShareTaskSection) => ({ taskName: t.taskName, kind: t.kind, fields: t.fields, groups: groups(t.groups) });
  if (snapshot.v === 2) return { v: 2, projectName: snapshot.projectName, expiresAt, tasks: snapshot.tasks.map(section) };
  return { v: snapshot.v, ...section(snapshot), expiresAt };
}

async function shareResponse(ctx: WorkerContext, req: Request, url: URL): Promise<Response> {
  const rest = url.pathname.slice(SHARE_PREFIX.length);
  const view = VIEW_PATH.exec(rest);
  const media = view ? null : MEDIA_PATH.exec(rest);
  if (!view && !media) return notFound();
  if (view ? req.method !== "GET" : !isReadMethod(req)) return errorResponse(405, "Method not allowed");
  const token = (view ?? media)![1]!;
  const share = (await findActiveShare(ctx, token)) ?? (await findActiveProjectShare(ctx, token));
  if (!share) return notFound();
  if (view) return json(toPublicShareView(share.snapshot, token, share.expiresAt));

  const rel = share.snapshot.assets[Number(media![2])];
  if (rel === undefined) return notFound();
  const res = (await serveR2(ctx.media, assetKey(rel), req.headers.get("range"))) ?? expiredAssetResponse(rel);
  if (req.method !== "HEAD") return res;
  await res.body?.cancel().catch(() => undefined); // headers only: do not leave the R2 stream pumping
  return new Response(null, { status: res.status, headers: res.headers });
}

export async function serveSharePublic(ctx: WorkerContext, req: Request, url: URL): Promise<Response> {
  try {
    return privateShareHeaders(await shareResponse(ctx, req, url));
  } catch (err) {
    // A storage failure gets a plain JSON error instead of the platform error page; nothing about the token leaks.
    console.error("share route failed", err instanceof Error ? err.message : err);
    return privateShareHeaders(errorResponse(500, "Share unavailable"));
  }
}

/** The viewer shell for `/?share=…`; the token is validated by the viewer's own /s/ fetch. */
export async function serveShareViewer(env: Env, req: Request, url: URL): Promise<Response> {
  const fetchPage = (path: string) => env.ASSETS.fetch(new Request(new URL(path, url.origin), { method: req.method, redirect: "manual" }));
  let page = await fetchPage(VIEWER_PAGE);
  if (page.status >= 300 && page.status < 400) {
    // Static Assets' default html_handling redirects ".../index.html" to the directory URL.
    await page.body?.cancel().catch(() => undefined);
    page = await fetchPage(PUBLIC_STATIC_PREFIX);
  }
  if (!page.ok) {
    await page.body?.cancel().catch(() => undefined);
    return privateShareHeaders(notFound());
  }
  const res = new Response(req.method === "HEAD" ? null : page.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  if (req.method === "HEAD") await page.body?.cancel().catch(() => undefined);
  return privateShareHeaders(res);
}

/** Allowlisted static files the viewer loads; everything else stays behind the gate. */
export async function servePublicStatic(env: Env, req: Request): Promise<Response> {
  const res = await env.ASSETS.fetch(req);
  if (res.status === 404) {
    await res.body?.cancel().catch(() => undefined);
    return notFound();
  }
  return res;
}
