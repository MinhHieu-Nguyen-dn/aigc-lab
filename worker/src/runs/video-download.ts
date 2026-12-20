/**
 * Streams a finished video task's MP4/MOV into R2: the container atom is checked on the first chunk,
 * the 500 MB cap is enforced while streaming, and a declared content-length uses a
 * FixedLengthStream (bounded multipart fallback otherwise). Redirects are refused.
 */
import { assetKey, putBytes, putStream } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";
import { extForFormat, readImageInfo } from "../../../src/server/image-meta.ts";
import { MIME_BY_EXT } from "../../../src/server/ref-media-validation.ts";
import { looksLikeVideoContainer, videoContentType, type VideoFileExt } from "../../../src/server/video-output-format.ts";

const VIDEO_DOWNLOAD_LIMIT = 500 * 1024 * 1024;
const VIDEO_DOWNLOAD_TIMEOUT_MS = 300_000;
const FRAME_DOWNLOAD_LIMIT = 50 * 1024 * 1024;
const FRAME_DOWNLOAD_TIMEOUT_MS = 60_000;

/** Streams the video into R2, checking the container atom on the first chunk and enforcing the size cap. */
export async function downloadVideo(ctx: WorkerContext, url: string, rel: string, ext: VideoFileExt = "mp4"): Promise<number> {
  // workerd has no redirect:"error"; manual + !ok rejects redirects like the Bun server did.
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(VIDEO_DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`Download failed with HTTP ${res.status} (the result URL may have expired)`);
  const declared = Number(res.headers.get("content-length"));
  if (declared > VIDEO_DOWNLOAD_LIMIT) throw new Error("Video is larger than 500 MB");
  const reader = res.body.getReader();
  const first = await reader.read();
  if (first.done || first.value.byteLength < 12 || !looksLikeVideoContainer(first.value, ext)) {
    await reader.cancel().catch(() => undefined);
    throw new Error(`Downloaded file is not an ${ext.toUpperCase()} video`);
  }
  let bytes = first.value.byteLength;
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(first.value); },
    async pull(c) {
      const { done, value } = await reader.read();
      if (done) { c.close(); return; }
      bytes += value.byteLength;
      if (bytes > VIDEO_DOWNLOAD_LIMIT) { c.error(new Error("Video is larger than 500 MB")); await reader.cancel().catch(() => undefined); return; }
      c.enqueue(value);
    },
  });
  await putStream(ctx.media, assetKey(rel), body, videoContentType(ext), Number.isFinite(declared) && declared > 0 ? declared : undefined);
  return bytes;
}

/** Downloads the task's last frame into R2 as `<relBase>.<sniffed ext>`; returns the relative path. */
export async function downloadLastFrame(ctx: WorkerContext, url: string, relBase: string): Promise<string> {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(FRAME_DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
  if (Number(res.headers.get("content-length")) > FRAME_DOWNLOAD_LIMIT) throw new Error("Last frame is larger than 50 MB");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > FRAME_DOWNLOAD_LIMIT) throw new Error("Last frame is larger than 50 MB");
  const info = readImageInfo(bytes.subarray(0, 65536));
  if (!info) throw new Error("Last frame is not a recognised image");
  const ext = extForFormat(info.format);
  const rel = `${relBase}.${ext}`;
  await putBytes(ctx.media, assetKey(rel), bytes, MIME_BY_EXT[ext]);
  return rel;
}
