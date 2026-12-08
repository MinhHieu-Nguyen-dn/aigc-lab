/**
 * Ad canvas routes, all under `/canvas` (outside `/api`, so the page keeps its own URL space):
 *   GET  /canvas/local/status            server, ffmpeg and saved-credential status (never the key)
 *   POST /canvas/local/save              download a Model Studio result into the run
 *   POST /canvas/local/save-json         store run.json / meta.json
 *   POST /canvas/local/split|merge       ffmpeg cut / join inside the run
 *   POST /canvas/local/upload            run file -> Model Studio temporary storage (oss://)
 *   GET  /canvas/api/runs                gallery registry built from disk
 *   GET  /canvas/output/:run/:file       saved run files (byte ranges)
 *   GET|POST /canvas/proxy/<path>        allowlisted Model Studio calls with the saved key
 *   GET  /canvas/, /canvas/presenter, /canvas/demos and assets from public/canvas
 * Slow calls (model streams, downloads, ffmpeg) lift Bun's idle timeout through `keepAlive`.
 */
import type { AppContext } from "../app-context.ts";
import { errorResponse, HttpError, json, readJsonObject, readJsonObjectCapped } from "../http-utils.ts";
import { Router } from "../router.ts";
import { ffmpegVersion } from "../canvas-ffmpeg-runner.ts";
import { mergeClips, splitClip } from "../canvas-media-edit.ts";
import { canvasCredentials, proxyModelStudio } from "../canvas-model-studio-proxy.ts";
import { MAX_RECORDING_BYTES, saveFromUrl, saveRecording, uploadToTemporaryStorage } from "../canvas-run-files.ts";
import { listCanvasRuns, serveCanvasOutput, serveCanvasStatic } from "../canvas-run-gallery.ts";

/** Disables the server idle timeout for one request (long upstream calls and ffmpeg runs). */
export type KeepAlive = (req: Request) => void;

const PROXY_PREFIX = "/canvas/proxy/";
const MAX_QUERY_CHARS = 2000;

export function registerCanvasRoutes(router: Router, keepAlive: KeepAlive): Router {
  return router
    .add("GET", "/canvas/local/status", async (_req, _p, ctx) => {
      const creds = canvasCredentials(ctx);
      return json({ ok: true, ffmpeg: await ffmpegVersion(), outDir: "canvas", creds: !!creds, host: creds?.origin ?? "" });
    })
    .add("POST", "/canvas/local/save", async (req, _p, ctx) => {
      keepAlive(req);
      return json(await saveFromUrl(ctx, await readJsonObject(req), req.signal));
    })
    .add("POST", "/canvas/local/save-json", async (req, _p, ctx) =>
      json(saveRecording(ctx, new URL(req.url).searchParams, await readJsonObjectCapped(req, MAX_RECORDING_BYTES))))
    .add("POST", "/canvas/local/split", async (req, _p, ctx) => {
      keepAlive(req);
      return json(await splitClip(ctx.imagesDir, await readJsonObject(req)));
    })
    .add("POST", "/canvas/local/merge", async (req, _p, ctx) => {
      keepAlive(req);
      return json(await mergeClips(ctx.imagesDir, await readJsonObject(req)));
    })
    .add("POST", "/canvas/local/upload", async (req, _p, ctx) => {
      keepAlive(req);
      return json(await uploadToTemporaryStorage(ctx, await readJsonObject(req)));
    })
    .add("GET", "/canvas/api/runs", async (_req, _p, ctx) => json(await listCanvasRuns(ctx)))
    .add("GET", "/canvas/output/:run/:file", (req, p, ctx) => serveCanvasOutput(ctx, p.run!, p.file!, req.headers.get("range")));
}

/** Builds the `/canvas` request handler used by app.ts. */
export function createCanvasHandler(keepAlive: KeepAlive): (req: Request, pathname: string, ctx: AppContext) => Promise<Response> {
  const router = registerCanvasRoutes(new Router(), keepAlive);
  return async (req, pathname, ctx) => {
    if (pathname === "/canvas") return new Response(null, { status: 308, headers: { location: "/canvas/" } });
    if (pathname.startsWith(PROXY_PREFIX)) {
      const { search } = new URL(req.url);
      if (search.length > MAX_QUERY_CHARS) return errorResponse(414, "Query string too long");
      try {
        keepAlive(req);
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
    return serveCanvasStatic(ctx, pathname.slice("/canvas/".length));
  };
}
