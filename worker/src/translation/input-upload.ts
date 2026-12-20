/**
 * Translation input upload for the Workers deployment: the browser posts the raw file body
 * (`POST /api/translation-uploads/{image,video}?filename=…`), it is validated with the same rules
 * as the Bun server, stored under `assets/translation-inputs/` (72 h R2 retention) and a signed
 * public link is returned. The UI then submits that link like any pasted URL.
 *
 * Videos validate a bounded prefix BEFORE any R2 object exists, then stream into R2 with the
 * declared length (no buffering of the whole file in the 128 MB isolate). Images are at most 10 MB
 * and buffered once for full validation. The Workers Free plan caps request bodies at 100 MB, so
 * videos are limited to 100 MB here (the Bun server allows Aidge's full 200 MB).
 */
import { MIME_BY_EXT, WORKER_MAX_VIDEO_UPLOAD_BYTES, avMagicMatches } from "../../../src/server/ref-media-validation.ts";
import {
  TRANSLATION_UPLOAD_MAX_BYTES, checkTranslationUpload, parseUploadKind, type TranslationUploadKind,
} from "../../../src/server/translation-upload-validation.ts";
import type { WorkerContext } from "../context.ts";
import { HttpError } from "../lib/http.ts";
import { putStream } from "../lib/r2.ts";
import { signSharedLink } from "../lib/shared-link-signing.ts";
import { SNIFF_BYTES, concat, drain, prefixThenReader } from "../store/refs-stream-upload.ts";

export const WORKER_TRANSLATION_UPLOAD_MAX_BYTES: Record<TranslationUploadKind, number> = {
  image: TRANSLATION_UPLOAD_MAX_BYTES.image,
  video: Math.min(TRANSLATION_UPLOAD_MAX_BYTES.video, WORKER_MAX_VIDEO_UPLOAD_BYTES),
};

const mb = (bytes: number): string => `${bytes / 1024 / 1024}MB`;

/** Reads at most `max` bytes (the declared length), refusing a body that turns out longer. */
async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(400, "The upload is longer than its content-length");
    }
    chunks.push(value);
  }
  return concat(chunks, total);
}

export async function uploadTranslationInput(ctx: WorkerContext, req: Request, kindParam: string): Promise<{ url: string; expiresAt: string }> {
  const kind = parseUploadKind(kindParam);
  const password = ctx.env.ACCESS_PASSWORD ?? "";
  if (!password) throw new HttpError(503, "Access password is not configured on the server");
  const body = req.body;
  const declared = Number(req.headers.get("content-length"));
  if (!body) throw new HttpError(400, "Missing upload body");
  if (!Number.isFinite(declared) || declared <= 0) throw new HttpError(411, "A content-length is required for uploads");
  const limit = WORKER_TRANSLATION_UPLOAD_MAX_BYTES[kind];
  if (declared > limit) throw new HttpError(413, `${kind === "image" ? "Image" : "Video"} exceeds ${mb(limit)} on this deployment`);
  const filename = new URL(req.url).searchParams.get("filename") ?? "";
  if (!filename) throw new HttpError(400, "A 'filename' query parameter is required");

  let name: string;
  let contentType: string;
  if (kind === "image") {
    const bytes = await readCapped(body, declared);
    const { ext, contentType: type } = await checkTranslationUpload(kind, new File([bytes], filename));
    name = `${crypto.randomUUID()}.${ext}`;
    contentType = type;
    await ctx.media.put(`assets/translation-inputs/${name}`, bytes, { httpMetadata: { contentType } });
  } else {
    const ext = (filename.split(".").pop() ?? "").toLowerCase();
    if (ext !== "mp4" && ext !== "mov") {
      await drain(body.getReader());
      throw new HttpError(400, "Not an MP4 or MOV video");
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let headBytes = 0;
    while (headBytes < SNIFF_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      headBytes += value.byteLength;
    }
    const head = concat(chunks, headBytes);
    if (!avMagicMatches(head, ext)) {
      await drain(reader);
      throw new HttpError(400, "Not an MP4 or MOV video");
    }
    name = `${crypto.randomUUID()}.${ext}`;
    contentType = MIME_BY_EXT[ext]!;
    const key = `assets/translation-inputs/${name}`;
    try {
      await putStream(ctx.media, key, prefixThenReader(head, reader), contentType, declared);
    } catch (err) {
      await reader.cancel().catch(() => undefined);
      await ctx.media.delete(key);
      throw err;
    }
  }
  return signSharedLink(new URL(req.url).origin, password, name);
}
