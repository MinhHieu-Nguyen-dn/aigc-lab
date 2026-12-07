/**
 * Writes into an ad canvas run in R2:
 *  - save:      streams a generated image/video (Model Studio OSS result URL) into the run;
 *               only https *.aliyuncs.com or the saved endpoint's origin, no redirects,
 *               300MB cap counted while streaming (R2 put commits only on a clean end);
 *  - save-json: stores the run recording (run.json) or its gallery card (meta.json).
 */
import { HttpError } from "../lib/http.ts";
import { putBytes, putStream } from "../lib/r2.ts";
import { enginePath, requireFileName, requireRunId } from "../../../src/server/canvas-names.ts";
import { modelStudioAuth, type WorkerContext } from "../context.ts";
import { liveRunKey, MEDIA_RE, mimeOf } from "./run-keys.ts";

const RECORDING_NAMES = new Set(["run.json", "meta.json"]);
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/** Result URLs come from Alibaba Cloud OSS; the saved endpoint's own origin is accepted too (local mocks). */
function allowedSource(ctx: WorkerContext, raw: unknown): URL {
  if (typeof raw !== "string" || raw.length > 4096) throw new HttpError(400, "'url' must be a URL string");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "'url' is not a valid URL");
  }
  const aliyun = url.protocol === "https:" && (url.hostname === "aliyuncs.com" || url.hostname.endsWith(".aliyuncs.com"));
  const savedOrigin = modelStudioAuth(ctx)?.origin;
  if (!aliyun && url.origin !== savedOrigin) throw new HttpError(400, "'url' must be an https Alibaba Cloud (*.aliyuncs.com) result URL");
  if (url.username || url.password) throw new HttpError(400, "'url' must not carry credentials");
  return url;
}

/** POST /canvas/local/save `{url, run, name}` -> `{path, file, bytes}`. */
export async function saveFromUrl(ctx: WorkerContext, body: Record<string, unknown>, signal: AbortSignal): Promise<{ path: string; file: string; bytes: number }> {
  const run = requireRunId(body.run);
  const name = requireFileName(body.name, "name", MEDIA_RE);
  const source = allowedSource(ctx, body.url);

  let res: Response;
  try {
    // workerd has no redirect:"error"; with "manual" a 3xx fails the !res.ok check below.
    res = await fetch(source, { redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]) });
  } catch (err) {
    throw new HttpError(502, `Download failed: ${(err as Error).name === "TimeoutError" ? "timed out" : "source unreachable"}`);
  }
  if (!res.ok || !res.body) throw new HttpError(502, `Download failed with HTTP ${res.status} (the result URL may have expired)`);
  if (Number(res.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) throw new HttpError(413, "File is larger than 300 MB");

  // Count bytes as they flow into R2; an oversized stream errors the put, so nothing is committed.
  let bytes = 0;
  const counted = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_DOWNLOAD_BYTES) throw new HttpError(413, "File is larger than 300 MB");
      controller.enqueue(chunk);
    },
  }));
  try {
    await putStream(ctx.media, liveRunKey(run, name), counted, mimeOf(name));
  } catch {
    throw bytes > MAX_DOWNLOAD_BYTES ? new HttpError(413, "File is larger than 300 MB") : new HttpError(502, "Download was interrupted");
  }
  return { path: enginePath(run, name), file: name, bytes };
}

/** POST /canvas/local/save-json?run=&name=run.json|meta.json with the JSON object body. */
export async function saveRecording(ctx: WorkerContext, query: URLSearchParams, body: Record<string, unknown>): Promise<{ ok: true; path: string }> {
  const run = requireRunId(query.get("run"));
  const name = query.get("name") ?? "";
  if (!RECORDING_NAMES.has(name)) throw new HttpError(400, "'name' must be run.json or meta.json");
  if (name === "meta.json" && body.runId !== undefined && body.runId !== run) throw new HttpError(400, "meta.json runId does not match the run");
  await putBytes(ctx.media, liveRunKey(run, name), JSON.stringify(body), "application/json");
  return { ok: true, path: enginePath(run, name) };
}
