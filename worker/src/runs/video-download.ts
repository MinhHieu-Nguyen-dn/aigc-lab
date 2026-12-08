/**
 * Streams a finished video task's MP4 into R2: the ftyp box is checked on the first chunk,
 * the 500 MB cap is enforced while streaming, and a declared content-length uses a
 * FixedLengthStream (bounded multipart fallback otherwise). Redirects are refused.
 */
import { assetKey, putStream } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";

const VIDEO_DOWNLOAD_LIMIT = 500 * 1024 * 1024;
const VIDEO_DOWNLOAD_TIMEOUT_MS = 300_000;

/** Streams the MP4 into R2, checking the ftyp box on the first chunk and enforcing the size cap. */
export async function downloadVideo(ctx: WorkerContext, url: string, rel: string): Promise<number> {
  // workerd has no redirect:"error"; manual + !ok rejects redirects like the Bun server did.
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(VIDEO_DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`Download failed with HTTP ${res.status} (the result URL may have expired)`);
  const declared = Number(res.headers.get("content-length"));
  if (declared > VIDEO_DOWNLOAD_LIMIT) throw new Error("Video is larger than 500 MB");
  const reader = res.body.getReader();
  const first = await reader.read();
  if (first.done || first.value.byteLength < 12 || String.fromCharCode(...first.value.subarray(4, 8)) !== "ftyp") {
    await reader.cancel().catch(() => undefined);
    throw new Error("Downloaded file is not an MP4 video");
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
  await putStream(ctx.media, assetKey(rel), body, "video/mp4", Number.isFinite(declared) && declared > 0 ? declared : undefined);
  return bytes;
}
