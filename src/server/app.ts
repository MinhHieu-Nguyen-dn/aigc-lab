/**
 * App wiring: opens the data dir + DB, registers routes and exposes a Bun.serve
 * starter. Always binds 127.0.0.1. Used by main.ts and by tests (in-process).
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Server } from "bun";
import type { AppContext } from "./app-context.ts";
import { openDatabase } from "./db.ts";
import { errorResponse } from "./http-utils.ts";
import { rejectForeignRequest } from "./request-guard.ts";
import { Router } from "./router.ts";
import { recoverInterruptedRuns } from "./run-store.ts";
import { registerCatalogCompileRunRoutes } from "./routes/catalog-compile-run-routes.ts";
import { registerImageRatingHistoryRoutes } from "./routes/image-rating-history-routes.ts";
import { registerAuthRoutes } from "./routes/model-studio-auth-routes.ts";
import { registerProjectTaskRoutes } from "./routes/project-task-routes.ts";
import { registerRefRoutes } from "./routes/ref-routes.ts";
import { registerAidgeTranslationRoutes } from "./routes/aidge-translation-routes.ts";
import { registerTranslationUploadRoutes, TRANSLATION_UPLOAD_PREFIX } from "./routes/translation-upload-routes.ts";
import { serveImagesFile, servePublic } from "./static-files.ts";
import { DEFAULT_POLL_INTERVAL_MS, recoverTranslationJobs, stopTranslationPolling } from "./translation-task-poller.ts";
import { SUBMIT_RETRY_BASE_MS } from "./video-task-client.ts";
import { DEFAULT_VIDEO_POLL_INTERVAL_MS, resumeVideoPolling, stopVideoPolling } from "./video-task-poller.ts";
import { registerLeaderboardRoutes } from "./routes/leaderboard-routes.ts";
import { registerCapabilitiesRoutes } from "./routes/capabilities-routes.ts";
import { registerVideoSlowDownRoutes } from "./routes/video-slow-down-routes.ts";
import { createCanvasHandler } from "./routes/canvas-routes.ts";

export interface AppOptions {
  imagesDir: string;
  publicDir: string;
  port: number;
  /** Delay between Aidge video task status queries (default 10s; tests use a few ms). */
  translationPollIntervalMs?: number;
  /** Delay between Model Studio video task status queries (default 15s; tests use a few ms). */
  videoPollIntervalMs?: number;
  /** First backoff before resubmitting a rate-limited video create call (default 5s; tests use a few ms). */
  videoSubmitRetryBaseMs?: number;
}

export interface RunningApp {
  ctx: AppContext;
  server: Server<undefined>;
  url: string;
  /** Stops translation and video pollers, waits for in-flight runs, then stops the server and closes the DB. */
  stop(): Promise<void>;
}

export function createContext(
  imagesDir: string, publicDir: string, translationPollIntervalMs = DEFAULT_POLL_INTERVAL_MS, videoPollIntervalMs = DEFAULT_VIDEO_POLL_INTERVAL_MS,
  videoSubmitRetryBaseMs = SUBMIT_RETRY_BASE_MS,
): AppContext {
  const absImages = resolve(imagesDir);
  mkdirSync(resolve(absImages, "projects"), { recursive: true });
  const ctx: AppContext = {
    db: openDatabase(absImages), imagesDir: absImages, publicDir: resolve(publicDir), pendingRuns: new Set(),
    translationPolling: { intervalMs: translationPollIntervalMs, timers: new Map(), failingSince: new Map(), stopped: false },
    videoPolling: { intervalMs: videoPollIntervalMs, timers: new Map(), failingSince: new Map(), activeSlots: new Map(), waiting: new Map(), submitRetryBaseMs: videoSubmitRetryBaseMs, stopped: false, abort: new AbortController() },
  };
  resumeVideoPolling(ctx, recoverInterruptedRuns(ctx));
  recoverTranslationJobs(ctx);
  return ctx;
}

export function buildRouter(): Router {
  const router = new Router();
  registerProjectTaskRoutes(router);
  registerRefRoutes(router);
  registerAuthRoutes(router);
  registerCatalogCompileRunRoutes(router);
  registerImageRatingHistoryRoutes(router);
  registerAidgeTranslationRoutes(router);
  registerTranslationUploadRoutes(router);
  registerLeaderboardRoutes(router);
  registerCapabilitiesRoutes(router);
  registerVideoSlowDownRoutes(router);
  return router;
}

/** Stops other sites from framing the UI (clickjacking the run/delete buttons). */
function withFramingProtection(res: Response): Response {
  res.headers.set("x-frame-options", "DENY");
  res.headers.set("content-security-policy", "frame-ancestors 'none'");
  return res;
}

export function startApp(opts: AppOptions): RunningApp {
  const ctx = createContext(opts.imagesDir, opts.publicDir, opts.translationPollIntervalMs, opts.videoPollIntervalMs, opts.videoSubmitRetryBaseMs);
  const router = buildRouter();
  const canvas = createCanvasHandler((req) => server.timeout(req, 0));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port,
    idleTimeout: 60,
    // Largest legitimate body is a 200MB video translation upload plus multipart overhead.
    maxRequestBodySize: 210 * 1024 * 1024,
    async fetch(req) {
      const rejected = rejectForeignRequest(req, server.port ?? opts.port);
      if (rejected) return withFramingProtection(rejected);
      const { pathname } = new URL(req.url);
      // Sending a large file on to R2 can leave the browser connection quiet for longer than idleTimeout.
      if (pathname.startsWith(TRANSLATION_UPLOAD_PREFIX)) server.timeout(req, 0);
      let res: Response;
      if (pathname.startsWith("/api/")) res = (await router.handle(req, pathname, ctx)) ?? errorResponse(404, "Not found");
      else if (pathname === "/canvas" || pathname.startsWith("/canvas/")) res = await canvas(req, pathname, ctx);
      else if (req.method !== "GET" && req.method !== "HEAD") res = errorResponse(405, "Method not allowed");
      else if (pathname.startsWith("/files/")) res = serveImagesFile(ctx, pathname.slice("/files/".length), req.headers.get("range"));
      else res = servePublic(ctx, pathname);
      return withFramingProtection(res);
    },
    error(err) {
      console.error(`Unhandled server error: ${err.message}`);
      return errorResponse(500, "Internal server error");
    },
  });
  return {
    ctx,
    server,
    url: `http://127.0.0.1:${server.port}`,
    async stop() {
      // Async jobs (translation and video generation) keep their task id and resume polling on the next start.
      stopTranslationPolling(ctx);
      stopVideoPolling(ctx);
      await Promise.allSettled([...ctx.pendingRuns]);
      await server.stop(true);
      ctx.db.close();
    },
  };
}
