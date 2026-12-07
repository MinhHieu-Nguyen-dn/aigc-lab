/**
 * R2 port of src/server/translation-file-download.ts: fetches Aidge result URLs (signed,
 * 7-day expiry) into assets/translations/<jobId>/ with hard size caps. Images buffer (small,
 * and the format is sniffed for the extension); video/audio stream end to end into R2 so a
 * large body never fills isolate memory. Partial objects are deleted on failure.
 */
import { extForFormat, readImageInfo } from "../../../src/server/image-meta.ts";
import { assetKey, putBytes } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";

export const IMAGE_DOWNLOAD_LIMIT = 50 * 1024 * 1024;
export const VIDEO_DOWNLOAD_LIMIT = 250 * 1024 * 1024;
export const IMAGE_DOWNLOAD_TIMEOUT_MS = 120_000;
export const VIDEO_DOWNLOAD_TIMEOUT_MS = 600_000;

/** True for absolute http(s) URLs; upstream URLs failing this are never rendered as links. */
export function isHttpUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

const AUDIO_EXTS = ["mp3", "wav", "m4a", "aac", "ogg", "flac"];

/** Audio extension from the URL path, else the content type, else mp3. */
export function audioExtension(url: string, contentType: string): string {
  try {
    const ext = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
    if (AUDIO_EXTS.includes(ext)) return ext;
  } catch {
    // fall through to the content type
  }
  const sub = /^audio\/(?:x-)?([a-z0-9]+)/i.exec(contentType)?.[1]?.toLowerCase();
  if (sub === "mpeg") return "mp3";
  return sub && AUDIO_EXTS.includes(sub) ? sub : "mp3";
}

const formatMb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)}MB`;

/** Fetches a result URL with a timeout and a declared-size check; throws on any failure. */
export async function fetchForDownload(url: string, maxBytes: number, timeoutMs: number): Promise<Response> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid download URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("Download URL must be http(s)");
  const res = await fetch(parsed, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) throw new Error(`Download exceeds ${formatMb(maxBytes)}`);
  return res;
}

/** Reads a body into memory with a hard cap (images only); oversized bodies are cut off. */
export async function bufferResponse(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Download exceeds ${formatMb(maxBytes)}`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) (out.set(chunk, offset), offset += chunk.byteLength);
  return out;
}

/**
 * Streams a response body into R2 with a byte cap; a partial object is removed on failure.
 * R2 put needs a known-length stream, so a declared content-length is re-asserted through a
 * FixedLengthStream (which also fails on truncation). Without content-length the body is
 * buffered under the same cap — Aidge's signed URLs always declare their length.
 */
export async function streamResponseToR2(ctx: WorkerContext, relPath: string, res: Response, maxBytes: number): Promise<void> {
  let total = 0;
  const guard = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        controller.error(new Error(`Download exceeds ${formatMb(maxBytes)}`));
        return;
      }
      controller.enqueue(chunk);
    },
  });
  const key = assetKey(relPath);
  const contentType = res.headers.get("content-type") ?? undefined;
  const options = contentType ? { httpMetadata: { contentType } } : undefined;
  const declared = Number(res.headers.get("content-length") ?? NaN);
  try {
    if (!res.body) {
      await ctx.media.put(key, new Uint8Array(), options);
    } else if (Number.isFinite(declared) && declared >= 0) {
      await ctx.media.put(key, res.body.pipeThrough(guard).pipeThrough(new FixedLengthStream(declared)), options);
    } else {
      await ctx.media.put(key, await bufferResponse(res, maxBytes), options);
    }
  } catch (err) {
    await ctx.media.delete(key).catch(() => undefined);
    throw err;
  }
}

/** Downloads an image into R2 named `<base>.<ext>` from its sniffed format; rejects non-images. */
export async function downloadImageToR2(ctx: WorkerContext, jobId: string, remoteUrl: string, base: string): Promise<string> {
  const res = await fetchForDownload(remoteUrl, IMAGE_DOWNLOAD_LIMIT, IMAGE_DOWNLOAD_TIMEOUT_MS);
  const bytes = await bufferResponse(res, IMAGE_DOWNLOAD_LIMIT);
  const info = readImageInfo(bytes.subarray(0, 65536));
  if (!info) throw new Error("Downloaded file is not a recognised image");
  const relPath = `translations/${jobId}/${base}.${extForFormat(info.format)}`;
  await putBytes(ctx.media, assetKey(relPath), bytes, res.headers.get("content-type") ?? undefined);
  return relPath;
}
