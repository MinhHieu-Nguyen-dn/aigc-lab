/**
 * Upload rules for references by task kind: allowed extensions, MIME types, size caps and
 * magic-byte checks for video (mp4/mov `ftyp`, webm EBML) and audio (mp3 ID3/frame sync,
 * wav RIFF/WAVE, m4a `ftyp`, aac ADTS). Image content checks stay in ref-store (image-meta).
 */
import { extname } from "node:path";
import { HttpError } from "./http-utils.ts";
import type { VideoMedia } from "./video-catalog-store.ts";
import type { RefRole } from "./video-mode-detection.ts";

export type TaskKind = "image" | "video";
export const REF_ROLES: readonly RefRole[] = ["ref", "first_frame", "last_frame"];

export const IMAGE_TASK_EXTS = ["jpg", "jpeg", "png", "bmp", "tiff", "tif", "webp", "gif"];
const VIDEO_TASK_EXTS: Record<VideoMedia, string[]> = {
  image: ["jpg", "jpeg", "png", "webp", "bmp"],
  video: ["mp4", "mov", "webm"],
  audio: ["mp3", "wav", "m4a", "aac"],
};

export const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", bmp: "image/bmp",
  tif: "image/tiff", tiff: "image/tiff", webp: "image/webp", gif: "image/gif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac",
};

/** Largest image accepted on upload; anything above Model Studio's 10 MB input limit is scaled down on the way in. */
/** Model Studio input limits for reference images (raw bytes; base64 adds ~33%). */
export const SEND_MAX_BYTES = 7 * 1024 * 1024;
export const SEND_MAX_SIDE = 8000;
export const SEND_MAX_ASPECT = 10;

export const MAX_IMAGE_UPLOAD_BYTES = 50 * 1024 * 1024;
/** HappyWan accepts reference videos up to 200 MB; the local server takes that much. */
export const MAX_VIDEO_UPLOAD_BYTES = 200 * 1024 * 1024;
/** The deployed Worker sits behind Cloudflare's 100 MB request-body limit (Free plan), so it caps lower. */
export const WORKER_MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_AUDIO_UPLOAD_BYTES = 15 * 1024 * 1024;

/** Image tasks: highest per-model ref limit in the docs (2.1 series); all refs are base64-encoded per model. */
export const MAX_IMAGE_TASK_REFS = 10;
export const MAX_IMAGE_TASK_TOTAL_BYTES = 40 * 1024 * 1024;
/**
 * Video tasks: 50 images + 10 videos + 10 audio clips + 2 frame slots (HappyWan limits, the widest
 * in the catalog). Per-model ref caps are enforced at compile time from the catalog.
 */
export const MAX_VIDEO_TASK_REFS = 72;
export const MAX_VIDEO_TASK_TOTAL_BYTES = 2048 * 1024 * 1024;

const MAX_BYTES_BY_MEDIA: Record<VideoMedia, number> = {
  image: MAX_IMAGE_UPLOAD_BYTES, video: MAX_VIDEO_UPLOAD_BYTES, audio: MAX_AUDIO_UPLOAD_BYTES,
};

export interface UploadKind {
  ext: string;
  media: VideoMedia;
  role: RefRole;
  maxBytes: number;
}

export function parseRole(value: unknown): RefRole {
  if (value === null || value === undefined || value === "") return "ref";
  if (typeof value === "string" && REF_ROLES.includes(value as RefRole)) return value as RefRole;
  throw new HttpError(400, `'role' must be one of: ${REF_ROLES.join(", ")}`);
}

/** Classifies an upload by file extension for the task kind and checks role compatibility. */
export function classifyUpload(kind: TaskKind, filename: string, role: RefRole): UploadKind {
  const ext = extname(filename).slice(1).toLowerCase();
  if (kind === "image") {
    if (!IMAGE_TASK_EXTS.includes(ext)) throw new HttpError(400, `Unsupported file type '.${ext}'; allowed: ${IMAGE_TASK_EXTS.join(", ")}`);
    if (role !== "ref") throw new HttpError(400, "Image tasks only accept role 'ref'");
    return { ext, media: "image", role, maxBytes: MAX_IMAGE_UPLOAD_BYTES };
  }
  const media = (Object.keys(VIDEO_TASK_EXTS) as VideoMedia[]).find((m) => VIDEO_TASK_EXTS[m].includes(ext));
  if (!media) {
    const all = Object.values(VIDEO_TASK_EXTS).flat().join(", ");
    throw new HttpError(400, `Unsupported file type '.${ext}'; allowed: ${all}`);
  }
  if (role !== "ref" && media !== "image") throw new HttpError(400, "First and last frames must be images");
  return { ext, media, role, maxBytes: MAX_BYTES_BY_MEDIA[media] };
}

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));

/** ISO base media box type at offset 4 (`ftyp` for mp4/m4a; QuickTime files may start with other atoms). */
function isoBox(bytes: Uint8Array): string {
  return bytes.length >= 12 ? ascii(bytes, 4, 8) : "";
}

const isAdts = (b: Uint8Array) => b.length > 2 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0;
const isMp3Frame = (b: Uint8Array) => b.length > 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0;

/** True when the bytes look like the claimed audio/video format. */
export function avMagicMatches(bytes: Uint8Array, ext: string): boolean {
  switch (ext) {
    case "mp4":
    case "m4a":
      return isoBox(bytes) === "ftyp";
    case "mov":
      return ["ftyp", "moov", "wide", "free", "mdat", "skip"].includes(isoBox(bytes));
    case "webm":
      return bytes.length > 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case "mp3":
      return (bytes.length > 3 && ascii(bytes, 0, 3) === "ID3") || isMp3Frame(bytes);
    case "wav":
      return bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WAVE";
    case "aac":
      return isAdts(bytes) || isoBox(bytes) === "ftyp";
    default:
      return false;
  }
}
