/**
 * R2 storage layout for ad canvas runs: live runs under `assets/canvas/<run>/<file>`
 * (8-day lifecycle) and seeded demos under `demos/<run>/<file>` (permanent). Names are
 * validated by the shared canvas-names rules before any key is built.
 */
import { ASSETS_PREFIX, DEMOS_PREFIX } from "../lib/r2.ts";
import { CANVAS_DIR_NAME } from "../../../src/server/canvas-names.ts";

/** Media extensions the canvas saves/uploads (JSON recordings go through save-json). */
export const MEDIA_RE = /\.(png|jpe?g|webp|mp4)$/i;

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".mp4": "video/mp4", ".json": "application/json",
};

export const mimeOf = (file: string): string =>
  MIME[file.slice(file.lastIndexOf(".")).toLowerCase()] ?? "application/octet-stream";

export const liveRunKey = (run: string, file: string): string =>
  `${ASSETS_PREFIX}${CANVAS_DIR_NAME}/${run}/${file}`;

export const demoRunKey = (run: string, file: string): string =>
  `${DEMOS_PREFIX}${run}/${file}`;

/** Live run object first, then the seeded demo copy; null when neither exists. */
export async function findRunObject(media: R2Bucket, run: string, file: string): Promise<R2ObjectBody | null> {
  return (await media.get(liveRunKey(run, file))) ?? (await media.get(demoRunKey(run, file)));
}
