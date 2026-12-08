/**
 * `POST /api/translation-uploads/{image,video}` (multipart `file`) → `{url, expiresAt}`.
 * It only hosts the file; the UI then submits the returned link like any pasted URL, so the
 * translation endpoints stay unchanged. The object name is random: filenames are not published.
 */
import { HttpError, json } from "../http-utils.ts";
import { hostTemporarily } from "../r2-media-storage.ts";
import type { Router } from "../router.ts";
import { assertUploadSize, checkTranslationUpload, parseUploadKind, TRANSLATION_UPLOAD_MAX_BYTES } from "../translation-upload-validation.ts";

export const TRANSLATION_UPLOAD_PREFIX = "/api/translation-uploads/";

export function registerTranslationUploadRoutes(router: Router): void {
  router.add("POST", `${TRANSLATION_UPLOAD_PREFIX}:kind`, async (req, p, ctx) => {
    const kind = parseUploadKind(p.kind);
    // Refuse an oversize body without buffering it (1MB of slack for the multipart wrapping). It is
    // still read and discarded: replying with bytes unread stalls the next request on the connection.
    const declared = Number(req.headers.get("content-length") ?? 0) - 1024 * 1024;
    if (declared > TRANSLATION_UPLOAD_MAX_BYTES[kind]) await req.body?.pipeTo(new WritableStream());
    assertUploadSize(kind, declared);
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw new HttpError(400, "Expected multipart/form-data with a 'file' field");
    }
    const file = form.get("file");
    if (!(file instanceof File)) throw new HttpError(400, "Missing 'file' field");
    const { ext, contentType } = await checkTranslationUpload(kind, file);
    const key = `assets/translation-inputs/${crypto.randomUUID()}.${ext}`;
    return json(await hostTemporarily(ctx.imagesDir, key, file, contentType), 201);
  });
}
