/**
 * /files/* from R2: only projects/ and translations/ under the assets/ prefix are exposed
 * (same allowlist as the Bun server). Missing objects render a clean "expired" placeholder
 * because the R2 lifecycle rule deletes assets after 72 hours while D1 rows still point at them.
 */
import { errorResponse } from "./http.ts";
import { assetKey, serveR2 } from "./r2.ts";
import type { WorkerContext } from "../context.ts";

const SERVED_ROOTS = ["projects/", "translations/"];
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|tiff?|svg)$/i;

const EXPIRED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">
<rect width="640" height="400" fill="#151a23"/>
<rect x="20" y="20" width="600" height="360" fill="none" stroke="#2a3345" stroke-width="2" rx="12"/>
<text x="320" y="185" fill="#8b9bb4" font-family="sans-serif" font-size="24" text-anchor="middle">Asset expired</text>
<text x="320" y="220" fill="#5b6b84" font-family="sans-serif" font-size="15" text-anchor="middle">Files on this deployment are kept for 72 hours.</text>
</svg>`;

/** Public URL for a stored relative path (identical shape to the Bun server). */
export const fileUrlFor = (relPath: string): string => `/files/${relPath.split("/").map(encodeURIComponent).join("/")}`;

export async function serveFilesRoute(ctx: WorkerContext, pathname: string, range: string | null): Promise<Response> {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname.slice("/files/".length));
  } catch {
    return errorResponse(400, "Malformed percent-encoding in path");
  }
  if (rel.includes("\0") || rel.split("/").some((s) => s === "" || s === "." || s === "..")) return errorResponse(404, "File not found");
  if (!SERVED_ROOTS.some((root) => rel.startsWith(root))) return errorResponse(404, "File not found");
  return (await serveR2(ctx.media, assetKey(rel), range)) ?? expiredAssetResponse(rel);
}

/** Answer for a stored file whose R2 object is gone: a placeholder image, or 410 for other media. */
export function expiredAssetResponse(rel: string): Response {
  if (IMAGE_EXT.test(rel)) {
    return new Response(EXPIRED_SVG, { status: 200, headers: { "content-type": "image/svg+xml", "cache-control": "no-store", "x-asset-expired": "1" } });
  }
  return errorResponse(410, "This file expired: uploaded and generated files are kept for 72 hours");
}
