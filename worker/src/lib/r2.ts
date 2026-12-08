/**
 * R2 blob adapter (the Worker's filesystem replacement). All created/uploaded assets live
 * under the `assets/` prefix, which an R2 lifecycle rule expires after 72 hours; seeded
 * canvas demos live under `demos/` and never expire. Large bodies stream end to end.
 */
export const ASSETS_PREFIX = "assets/";
export const DEMOS_PREFIX = "demos/";

/** R2 key for a Bun-style relative path (projects/... or translations/...). */
export const assetKey = (relPath: string): string => ASSETS_PREFIX + relPath;

export async function putBytes(media: R2Bucket, key: string, bytes: Uint8Array | ArrayBuffer | string, contentType?: string): Promise<void> {
  await media.put(key, bytes, contentType ? { httpMetadata: { contentType } } : undefined);
}

/**
 * Streams a body into R2. workerd requires a known length for a plain put, so when the
 * length is declared we pipe through a FixedLengthStream; otherwise we fall back to a
 * multipart upload buffering one 8MB part at a time (bounded memory).
 */
export async function putStream(media: R2Bucket, key: string, body: ReadableStream<Uint8Array>, contentType?: string, knownLength?: number): Promise<void> {
  const httpMetadata = contentType ? { contentType } : undefined;
  if (knownLength !== undefined && knownLength >= 0) {
    const fixed = new FixedLengthStream(knownLength);
    const piped = body.pipeTo(fixed.writable).catch(() => undefined);
    try {
      await media.put(key, fixed.readable, httpMetadata ? { httpMetadata } : undefined);
    } catch (err) {
      // Stop the pipe and release the source body before the caller answers: a dangling
      // read on the request stream after the response is an uncaught workerd exception.
      await fixed.writable.abort().catch(() => undefined);
      await piped;
      throw err;
    }
    await piped;
    return;
  }
  const upload = await media.createMultipartUpload(key, httpMetadata ? { httpMetadata } : undefined);
  const PART_BYTES = 8 * 1024 * 1024;
  const parts: R2UploadedPart[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const flush = async (): Promise<void> => {
    if (!pendingBytes) return;
    const buf = new Uint8Array(pendingBytes);
    let off = 0;
    for (const chunk of pending) { buf.set(chunk, off); off += chunk.byteLength; }
    pending = []; pendingBytes = 0;
    parts.push(await upload.uploadPart(parts.length + 1, buf));
  };
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending.push(value); pendingBytes += value.byteLength;
      if (pendingBytes >= PART_BYTES) await flush();
    }
    await flush();
    if (!parts.length) parts.push(await upload.uploadPart(1, new Uint8Array(0)));
    await upload.complete(parts);
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await upload.abort().catch(() => undefined);
    throw err;
  }
}

/** Streams one object into another key (R2 has no server-side copy). False when the source is gone. */
export async function copyObject(media: R2Bucket, srcKey: string, destKey: string): Promise<boolean> {
  const obj = await media.get(srcKey);
  if (!obj) return false;
  await media.put(destKey, obj.body, { httpMetadata: obj.httpMetadata });
  return true;
}

/** Deletes every object under a prefix (bounded); used when projects/tasks/runs are deleted. */
export async function deletePrefix(media: R2Bucket, prefix: string, max = 5000): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const page = await media.list({ prefix, cursor, limit: 1000 });
    if (page.objects.length) {
      await media.delete(page.objects.map((o) => o.key));
      deleted += page.objects.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && deleted < max);
  return deleted;
}

/** Keys under a prefix (bounded), for the canvas gallery and cleanup. */
export async function listKeys(media: R2Bucket, prefix: string, max = 10000): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await media.list({ prefix, cursor, limit: 1000 });
    for (const o of page.objects) keys.push(o.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && keys.length < max);
  return keys;
}

/**
 * Serves one object with single byte-range support (videos seek). Returns null when the
 * object is missing so callers can render an "expired" placeholder instead of a broken view.
 */
export async function serveR2(media: R2Bucket, key: string, rangeHeader: string | null, cache = "private, max-age=3600"): Promise<Response | null> {
  const headers: Record<string, string> = { "cache-control": cache, "x-content-type-options": "nosniff", "accept-ranges": "bytes" };
  const full = async (): Promise<Response | null> => {
    const obj = await media.get(key);
    if (!obj) return null;
    if (obj.httpMetadata?.contentType) headers["content-type"] = obj.httpMetadata.contentType;
    headers["content-length"] = String(obj.size);
    return new Response(obj.body, { headers });
  };
  const m = rangeHeader ? /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim()) : null;
  if (!m || (!m[1] && !m[2])) return full();
  const head = await media.head(key);
  if (!head) return null;
  const size = head.size;
  // `bytes=-N` is the last N bytes; `bytes=N-` runs to the end.
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  }
  const obj = await media.get(key, { range: { offset: start, length: end - start + 1 } });
  if (!obj) return null;
  headers["content-range"] = `bytes ${start}-${end}/${size}`;
  headers["content-length"] = String(end - start + 1);
  if (obj.httpMetadata?.contentType) headers["content-type"] = obj.httpMetadata.contentType;
  return new Response(obj.body, { status: 206, headers });
}
