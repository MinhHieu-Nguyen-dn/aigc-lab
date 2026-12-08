/**
 * Downloads Aidge result files (signed URLs expire after 7 days) into
 * `<images>/translations/<jobId>/`, streaming to disk with a hard size cap so an oversized or
 * endless body is cut off instead of filling memory or the disk. Partial files are removed on failure.
 */
import { renameSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { extForFormat, readImageInfo } from "./image-meta.ts";

export const IMAGE_DOWNLOAD_LIMIT = 50 * 1024 * 1024;
export const VIDEO_DOWNLOAD_LIMIT = 250 * 1024 * 1024;
export const IMAGE_DOWNLOAD_TIMEOUT_MS = 120_000;
export const VIDEO_DOWNLOAD_TIMEOUT_MS = 600_000;

export function translationsRoot(imagesDir: string): string {
  return resolve(imagesDir, "translations");
}

export function translationDir(imagesDir: string, jobId: string): string {
  return resolve(translationsRoot(imagesDir), jobId);
}

export function removeTranslationDir(imagesDir: string, jobId: string): void {
  rmSync(translationDir(imagesDir, jobId), { recursive: true, force: true });
}

/** True for absolute http(s) URLs; upstream URLs failing this are dropped so they are never rendered as links. */
export function isHttpUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

const formatMb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)}MB`;

/**
 * Streams `url` to `dest` (via a `.part` file). Returns the byte count and the response content type.
 * `stop` (optional) aborts the download together with the timeout.
 */
export async function downloadToFile(url: string, dest: string, maxBytes: number, timeoutMs: number, stop?: AbortSignal): Promise<{ bytes: number; contentType: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid download URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("Download URL must be http(s)");
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(parsed, { signal: stop ? AbortSignal.any([timeout, stop]) : timeout });
  if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) throw new Error(`Download exceeds ${formatMb(maxBytes)}`);
  const contentType = res.headers.get("content-type") ?? "";
  await mkdir(resolve(dest, ".."), { recursive: true });
  const part = `${dest}.part`;
  const sink = Bun.file(part).writer();
  let total = 0;
  try {
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`Download exceeds ${formatMb(maxBytes)}`);
        }
        sink.write(value);
      }
    }
    await sink.end();
    renameSync(part, dest);
    return { bytes: total, contentType };
  } catch (err) {
    await Promise.resolve(sink.end()).catch(() => undefined);
    rmSync(part, { force: true });
    throw err;
  }
}

/** Downloads an image and names it `<baseName>.<ext>` from its sniffed format; rejects non-images. */
export async function downloadImageFile(url: string, dir: string, baseName: string): Promise<string> {
  const tmp = resolve(dir, `${baseName}.download`);
  await downloadToFile(url, tmp, IMAGE_DOWNLOAD_LIMIT, IMAGE_DOWNLOAD_TIMEOUT_MS);
  const head = new Uint8Array(await Bun.file(tmp).slice(0, 65536).arrayBuffer());
  const info = readImageInfo(head);
  if (!info) {
    rmSync(tmp, { force: true });
    throw new Error("Downloaded file is not a recognised image");
  }
  const dest = resolve(dir, `${baseName}.${extForFormat(info.format)}`);
  renameSync(tmp, dest);
  return dest;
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
