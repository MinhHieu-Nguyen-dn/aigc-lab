/**
 * Ad canvas routes on Cloudflare Workers, all under `/canvas` (the entry calls this handler
 * for `/canvas` and `/canvas/...`):
 *   GET  /canvas/local/status       server + saved-credential status; ffmpeg is unavailable
 *   POST /canvas/local/save         stream a Model Studio result into the run (R2)
 *   POST /canvas/local/save-json    store run.json / meta.json
 *   POST /canvas/local/split|merge  501 — ffmpeg cannot run on Workers
 *   POST /canvas/local/upload       run file -> Model Studio temporary storage (oss://)
 *   GET  /canvas/api/runs           gallery registry built from R2 (live runs + demos)
 *   GET  /canvas/output/:run/:file  saved run files (byte ranges)
 *   GET|POST /canvas/proxy/<path>   allowlisted Model Studio calls with the saved key
 *   GET  /canvas/, presenter, demos and assets via the ASSETS binding
 */
import { Router } from "../../../src/server/router.ts";
import { errorResponse, HttpError, json, readJsonObject, readJsonObjectCapped } from "../lib/http.ts";
import { modelStudioAuth, type WorkerContext } from "../context.ts";
import { saveFromUrl, saveRecording } from "../canvas/save-run-files.ts";
import { uploadToTemporaryStorage } from "../canvas/upload-run-file.ts";
import { proxyModelStudio } from "../canvas/proxy-model-studio.ts";
import { listCanvasRuns, serveCanvasOutput } from "../canvas/run-gallery.ts";
import { serveCanvasStatic } from "../canvas/static-pages.ts";
import { MAX_RECORDING_BYTES } from "../../../src/server/canvas-run-policy.ts";

const PROXY_PREFIX = "/canvas/proxy/";
const MAX_QUERY_CHARS = 2000;
const FFMPEG_DISABLED = "ffmpeg is not available on this deployment (Cloudflare Workers); the canvas split/merge steps are disabled.";

/** Builds the `/canvas` request handler used by the Worker entry. */
export function createCanvasHandler(): (req: Request, pathname: string, ctx: WorkerContext) => Promise<Response> {
  const router = new Router<WorkerContext>();
  router
    .add("GET", "/canvas/local/status", (_req, _p, ctx) => {
      const creds = modelStudioAuth(ctx);
      return json({ ok: true, ffmpeg: null, ffmpegUnavailable: true, outDir: "canvas", creds: !!creds, host: creds?.origin ?? "" });
    })
    .add("POST", "/canvas/local/save", async (req, _p, ctx) => json(await saveFromUrl(ctx, await readJsonObject(req), req.signal)))
    .add("POST", "/canvas/local/save-json", async (req, _p, ctx) =>
      json(await saveRecording(ctx, new URL(req.url).searchParams, await readJsonObjectCapped(req, MAX_RECORDING_BYTES))))
    .add("POST", "/canvas/local/split", () => errorResponse(501, FFMPEG_DISABLED))
    .add("POST", "/canvas/local/merge", () => errorResponse(501, FFMPEG_DISABLED))
    .add("POST", "/canvas/local/upload", async (req, _p, ctx) => json(await uploadToTemporaryStorage(ctx, await readJsonObject(req))))
    .add("GET", "/canvas/api/runs", async (_req, _p, ctx) => json(await listCanvasRuns(ctx.media)))
    .add("GET", "/canvas/output/:run/:file", (req, p, ctx) => serveCanvasOutput(ctx.media, p.run!, p.file!, req.headers.get("range")));

  return async (req, pathname, ctx) => {
    if (pathname === "/canvas") return new Response(null, { status: 308, headers: { location: "/canvas/" } });
    if (pathname.startsWith(PROXY_PREFIX)) {
      const { search } = new URL(req.url);
      if (search.length > MAX_QUERY_CHARS) return errorResponse(414, "Query string too long");
      try {
        return await proxyModelStudio(ctx, req, pathname.slice(PROXY_PREFIX.length - 1), search);
      } catch (err) {
        if (err instanceof HttpError) return errorResponse(err.status, err.message);
        console.error(`Canvas proxy failed: ${(err as Error)?.name ?? "Error"}`);
        return errorResponse(500, "Internal server error");
      }
    }
    const routed = await router.handle(req, pathname, ctx);
    if (routed) return routed;
    if (req.method !== "GET" && req.method !== "HEAD") return errorResponse(405, "Method not allowed");
    return serveCanvasStatic(req, ctx.env, pathname.slice("/canvas/".length));
  };
}
