/**
 * Writes into an ad canvas run folder:
 *  - save:      downloads a generated image/video (Model Studio OSS result URL) into the run;
 *               only https OSS result hosts or the saved endpoint's origin, no redirects, size-capped;
 *  - save-json: stores the run recording (run.json) or its gallery card (meta.json);
 *  - upload:    sends a run file to Model Studio temporary storage (oss://) with the saved key.
 */
import { renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import type { AppContext } from "./app-context.ts";
import { HttpError } from "./http-utils.ts";
import { enginePath, requireFileName, requireRunId, runFile, runFolder } from "./canvas-paths.ts";
import { canvasCredentials, requireCanvasCredentials } from "./canvas-model-studio-proxy.ts";
import { fetchPolicy, uploadFile } from "./video-media-uploader.ts";

const MEDIA = /\.(png|jpe?g|webp|mp4)$/i;
const RECORDING_NAMES = new Set(["run.json", "meta.json"]);
/** Recordings carry shrunk photos and bounded call logs; a few MB is the legitimate ceiling. */
export const MAX_RECORDING_BYTES = 5 * 1024 * 1024;
/** Result objects live on OSS virtual-host or path-style hosts, not on other Alibaba Cloud services. */
const OSS_HOST = /^(?:[a-z0-9-]+\.)?oss-[a-z0-9-]+\.aliyuncs\.com$/i;
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".mp4": "video/mp4" };

/** Result URLs come from Alibaba Cloud OSS; the saved endpoint's own origin is accepted too (local mocks). */
export function allowedSource(ctx: AppContext, raw: unknown): URL {
  if (typeof raw !== "string" || raw.length > 4096) throw new HttpError(400, "'url' must be a URL string");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "'url' is not a valid URL");
  }
  const oss = url.protocol === "https:" && OSS_HOST.test(url.hostname);
  const savedOrigin = canvasCredentials(ctx)?.origin;
  if (!oss && url.origin !== savedOrigin) throw new HttpError(400, "'url' must be an https Alibaba Cloud OSS result URL");
  if (url.username || url.password) throw new HttpError(400, "'url' must not carry credentials");
  return url;
}

/** POST /canvas/local/save `{url, run, name}` -> `{path, file, bytes}`. */
export async function saveFromUrl(ctx: AppContext, body: Record<string, unknown>, signal: AbortSignal): Promise<{ path: string; file: string; bytes: number }> {
  const run = requireRunId(body.run);
  const name = requireFileName(body.name, "name", MEDIA);
  const source = allowedSource(ctx, body.url);
  runFolder(ctx.imagesDir, run, true);
  const target = runFile(ctx.imagesDir, run, name, "name");

  let res: Response;
  try {
    res = await fetch(source, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]) });
  } catch (err) {
    throw new HttpError(502, `Download failed: ${(err as Error).name === "TimeoutError" ? "timed out" : "source unreachable"}`);
  }
  if (!res.ok || !res.body) throw new HttpError(502, `Download failed with HTTP ${res.status} (the result URL may have expired)`);
  if (Number(res.headers.get("content-length")) > MAX_DOWNLOAD_BYTES) throw new HttpError(413, "File is larger than 300 MB");

  const part = `${target}.part`;
  const writer = Bun.file(part).writer();
  const reader = res.body.getReader();
  let bytes = 0;
  try {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      bytes += r.value.byteLength;
      if (bytes > MAX_DOWNLOAD_BYTES) throw new HttpError(413, "File is larger than 300 MB");
      // Await each write so a slow disk applies backpressure instead of buffering the whole file.
      await writer.write(r.value);
    }
    await writer.end();
    renameSync(part, target);
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await Promise.resolve(writer.end()).catch(() => undefined);
    rmSync(part, { force: true });
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, "Download was interrupted");
  }
  return { path: enginePath(run, name), file: name, bytes };
}

/** POST /canvas/local/save-json?run=&name=run.json|meta.json with the JSON object body. */
export function saveRecording(ctx: AppContext, query: URLSearchParams, body: Record<string, unknown>): { ok: true; path: string } {
  const run = requireRunId(query.get("run"));
  const name = query.get("name") ?? "";
  if (!RECORDING_NAMES.has(name)) throw new HttpError(400, "'name' must be run.json or meta.json");
  if (name === "meta.json" && body.runId !== undefined && body.runId !== run) throw new HttpError(400, "meta.json runId does not match the run");
  runFolder(ctx.imagesDir, run, true);
  const target = runFile(ctx.imagesDir, run, name, "name");
  const part = `${target}.part`;
  try {
    writeFileSync(part, JSON.stringify(body));
    renameSync(part, target);
  } finally {
    rmSync(part, { force: true });
  }
  return { ok: true, path: enginePath(run, name) };
}

/** POST /canvas/local/upload `{run, file, model}` -> `{url: "oss://..."}` (valid ~48h, bound to the model). */
export async function uploadToTemporaryStorage(ctx: AppContext, body: Record<string, unknown>): Promise<{ url: string }> {
  const run = requireRunId(body.run);
  const file = requireFileName(body.file, "file", MEDIA);
  if (typeof body.model !== "string" || !MODEL_RE.test(body.model)) throw new HttpError(400, "'model' must be a model id");
  const path = runFile(ctx.imagesDir, run, file);
  try {
    if (!statSync(path).isFile()) throw new Error("not a file");
  } catch {
    throw new HttpError(404, "File not found in this run");
  }
  const creds = requireCanvasCredentials(ctx);
  const source = { path, mime: MIME[extname(file).toLowerCase()] ?? "application/octet-stream" };
  // Never aborted by app stop: the request is bounded by the helpers' own timeouts.
  const stop = new AbortController().signal;
  try {
    const policy = await fetchPolicy(creds.endpoint, creds.apiKey, body.model, stop);
    return { url: await uploadFile(policy, file, source, stop) };
  } catch (err) {
    throw new HttpError(502, (err as Error).message.split(creds.apiKey).join("***"));
  }
}
