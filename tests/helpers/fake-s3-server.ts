/**
 * Just enough of the S3 API on 127.0.0.1 for upload tests: single PUT, multipart upload and GET.
 * Signatures are not verified. Set `refuse` to answer every request with AccessDenied.
 */
export function startFakeS3() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string | null }>();
  const pending = new Map<string, { contentType: string | null; parts: Map<number, Uint8Array> }>();
  const state = { refuse: false, requests: 0 };
  const xml = (body: string, status = 200) => new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, { status, headers: { "content-type": "application/xml" } });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 64 * 1024 * 1024,
    async fetch(req) {
      state.requests++;
      if (state.refuse) return xml("<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>", 403);
      const url = new URL(req.url);
      const uploadId = url.searchParams.get("uploadId");
      if (req.method === "POST" && url.searchParams.has("uploads")) {
        const id = crypto.randomUUID();
        pending.set(id, { contentType: req.headers.get("content-type"), parts: new Map() });
        return xml(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
      }
      const upload = uploadId ? pending.get(uploadId) : undefined;
      if (req.method === "PUT" && upload) {
        upload.parts.set(Number(url.searchParams.get("partNumber")), new Uint8Array(await req.arrayBuffer()));
        return new Response(null, { headers: { etag: `"part-${upload.parts.size}"` } });
      }
      if (req.method === "POST" && upload) {
        const ordered = [...upload.parts].sort((a, b) => a[0] - b[0]).map(([, bytes]) => bytes);
        objects.set(url.pathname, { bytes: new Uint8Array(Buffer.concat(ordered)), contentType: upload.contentType });
        return xml(`<CompleteMultipartUploadResult><ETag>"done"</ETag></CompleteMultipartUploadResult>`);
      }
      if (req.method === "PUT") {
        objects.set(url.pathname, { bytes: new Uint8Array(await req.arrayBuffer()), contentType: req.headers.get("content-type") });
        return new Response(null, { headers: { etag: '"one"' } });
      }
      const stored = req.method === "GET" ? objects.get(url.pathname) : undefined;
      if (stored) return new Response(new Uint8Array(stored.bytes), { headers: { "content-type": stored.contentType ?? "" } });
      return xml("<Error><Code>NoSuchKey</Code></Error>", 404);
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, objects, state, stop: () => server.stop(true) };
}
