/**
 * Worker entry: HTTPS redirect, the public routes (signed /shared/ links for translation inputs,
 * task share links under /s/, the share viewer at /?share= and its allowlisted static files),
 * then the password gate (covers assets and API alike), then
 * API routes, /files from R2, the ad canvas, and Workers Static Assets with an index.html SPA
 * fallback only for the client route shapes (shared spa-paths). The scheduled handler (cron)
 * advances async video tasks and unfinished runs.
 */
import { Router } from "../../src/server/router.ts";
import { isSpaPath } from "../../src/server/spa-paths.ts";
import { errorResponse } from "./lib/http.ts";
import { withSecurityHeaders } from "./lib/http.ts";
import { httpsRedirect } from "./lib/https-only.ts";
import { makeContext, type WorkerContext } from "./context.ts";
import { gateResponse } from "./gate.ts";
import { serveFilesRoute } from "./lib/files.ts";
import { registerCapabilitiesRoutes } from "./capabilities.ts";
import { registerProjectTaskRoutes } from "./routes/projects.ts";
import { registerRefRoutes } from "./routes/refs.ts";
import { registerCatalogRoutes } from "./routes/catalog.ts";
import { registerCredentialRoutes } from "./routes/credentials.ts";
import { registerRunRoutes } from "./routes/runs.ts";
import { registerVideoSlowDownRoutes } from "./routes/video-slow-down.ts";
import { registerTranslationRoutes } from "./routes/translations.ts";
import { registerTranslationUploadRoutes } from "./routes/translation-uploads.ts";
import { isSharedPath, serveSharedInput } from "./lib/shared-input-route.ts";
import {
  isPublicStaticRequest, isSharePublicPath, isShareViewerRequest, servePublicStatic, serveShareViewer, serveSharePublic,
} from "./lib/share-public-route.ts";
import { registerTaskShareRoutes } from "./routes/task-shares.ts";
import { registerProjectShareRoutes } from "./routes/project-shares.ts";
import { registerRatingsHistoryRoutes } from "./routes/ratings-history.ts";
import { createCanvasHandler } from "./routes/canvas.ts";
import { cronTick } from "./cron.ts";

function buildApiRouter(): Router<WorkerContext> {
  const router = new Router<WorkerContext>();
  registerProjectTaskRoutes(router);
  registerRefRoutes(router);
  registerCatalogRoutes(router);
  registerCredentialRoutes(router);
  registerCapabilitiesRoutes(router);
  registerRunRoutes(router);
  registerVideoSlowDownRoutes(router);
  registerTranslationRoutes(router);
  registerTranslationUploadRoutes(router);
  registerRatingsHistoryRoutes(router);
  registerTaskShareRoutes(router);
  registerProjectShareRoutes(router);
  return router;
}

const apiRouter = buildApiRouter();
const canvasHandler = createCanvasHandler();

/** Static assets via the ASSETS binding; deep links fall back to the SPA shell. */
async function serveStatic(req: Request, env: Env, url: URL): Promise<Response> {
  const res = await env.ASSETS.fetch(req);
  if (res.status !== 404) return res;
  if (req.method !== "GET" && req.method !== "HEAD") return errorResponse(405, "Method not allowed");
  if (isSpaPath(url.pathname)) {
    const index = await env.ASSETS.fetch(new Request(new URL("/index.html", url.origin), { method: "GET" }));
    if (index.ok) {
      return new Response(index.body, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
    }
  }
  return errorResponse(404, "Not found");
}

export default {
  async fetch(req: Request, env: Env, exec: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const redirect = httpsRedirect(url);
    if (redirect) return redirect;
    // Outside the password gate: signed links for Aidge to download an upload, and task share links.
    if (isSharedPath(url.pathname)) return withSecurityHeaders(await serveSharedInput(makeContext(env, exec), req, url));
    if (isSharePublicPath(url.pathname)) return withSecurityHeaders(await serveSharePublic(makeContext(env, exec), req, url));
    if (isShareViewerRequest(req, url)) return withSecurityHeaders(await serveShareViewer(env, req, url));
    if (isPublicStaticRequest(req, url)) return withSecurityHeaders(await servePublicStatic(env, req));
    const gated = await gateResponse(req, env, url);
    if (gated) return withSecurityHeaders(gated);
    const ctx = makeContext(env, exec);
    const pathname = url.pathname;
    let res: Response;
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      res = (await apiRouter.handle(req, pathname, ctx)) ?? errorResponse(404, "Not found");
    } else if (pathname.startsWith("/files/")) {
      res = await serveFilesRoute(ctx, pathname, req.headers.get("range"));
    } else if (pathname === "/canvas" || pathname.startsWith("/canvas/")) {
      res = await canvasHandler(req, pathname, ctx);
    } else {
      res = await serveStatic(req, env, url);
    }
    return withSecurityHeaders(res);
  },

  async scheduled(_event: ScheduledEvent, env: Env, exec: ExecutionContext): Promise<void> {
    exec.waitUntil(cronTick(makeContext(env, exec)));
  },
};
