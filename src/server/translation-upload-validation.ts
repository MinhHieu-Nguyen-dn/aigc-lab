/**
 * Checks for files uploaded as translation inputs, matching Aidge's documented limits:
 * images PNG/JPEG/BMP/WEBP up to 10MB and 4000px per side; videos MP4/MOV up to 200MB.
 * The type is decided by the file's content where possible, never trusted from the browser.
 * The 3-minute video length limit is left to Aidge (reading it needs a media decoder).
 */
import { extname } from "node:path";
import { HttpError } from "./http-utils.ts";
import { extForFormat, readImageInfo } from "./image-meta.ts";
import { avMagicMatches, MIME_BY_EXT } from "./ref-media-validation.ts";

export type TranslationUploadKind = "image" | "video";

export const TRANSLATION_UPLOAD_MAX_BYTES: Record<TranslationUploadKind, number> = {
  image: 10 * 1024 * 1024,
  video: 200 * 1024 * 1024,
};
const MAX_IMAGE_SIDE = 4000;

export function parseUploadKind(value: string): TranslationUploadKind {
  if (value === "image" || value === "video") return value;
  throw new HttpError(404, "Not found");
}

export function assertUploadSize(kind: TranslationUploadKind, bytes: number): void {
  const limit = TRANSLATION_UPLOAD_MAX_BYTES[kind];
  if (bytes > limit) throw new HttpError(413, `${kind === "image" ? "Image" : "Video"} exceeds ${limit / 1024 / 1024}MB`);
}

/** Returns the extension and MIME type to store the file under. */
export async function checkTranslationUpload(kind: TranslationUploadKind, file: File): Promise<{ ext: string; contentType: string }> {
  if (!file.size) throw new HttpError(400, "The file is empty");
  assertUploadSize(kind, file.size);
  let ext: string;
  if (kind === "image") {
    const info = readImageInfo(new Uint8Array(await file.arrayBuffer()));
    if (!info || info.format === "gif") throw new HttpError(400, "Not a PNG, JPEG, BMP or WEBP image");
    if (info.width > MAX_IMAGE_SIDE || info.height > MAX_IMAGE_SIDE) {
      throw new HttpError(400, `Image is ${info.width}×${info.height}px; Aidge accepts up to ${MAX_IMAGE_SIDE}px per side`);
    }
    ext = extForFormat(info.format);
  } else {
    ext = extname(file.name).slice(1).toLowerCase();
    if ((ext !== "mp4" && ext !== "mov") || !avMagicMatches(new Uint8Array(await file.slice(0, 12).arrayBuffer()), ext)) {
      throw new HttpError(400, "Not an MP4 or MOV video");
    }
  }
  return { ext, contentType: MIME_BY_EXT[ext] };
}
