/**
 * History ZIP download (port of src/server/history-zip-download.ts reading R2 instead of
 * disk). Expired objects (72h R2 lifecycle) are skipped so the rest still downloads.
 * The streaming ZIP writer itself lives in zip-writer.ts.
 */
import { extname } from "node:path";
import type { HistoryImage } from "../../../src/server/image-history-store.ts";
import { HttpError } from "../lib/http.ts";
import { assetKey } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";
import { zipStream, type ZipEntry } from "./zip-writer.ts";

const ZIP_MAX_ENTRIES = 0xffff;
const ZIP_MAX_BYTES = 0xffffffff;

/** A name safe as one path segment on every OS. */
function segment(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").trim().replace(/^\.+/, "").slice(0, 80).trim();
  return cleaned || "untitled";
}

function timestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * Resolves an image URL (`/files/...`) to an R2 key under `projects/`, mirroring safeResolve:
 * decoded, no NUL, no `..` traversal, leading slashes stripped. Null when outside the prefix.
 */
function imageKey(url: string): string | null {
  if (!url.startsWith("/files/")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.slice("/files/".length));
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const parts: string[] = [];
  for (const seg of decoded.replace(/^\/+/, "").split("/")) {
    if (seg === "..") return null;
    if (seg && seg !== ".") parts.push(seg);
  }
  const rel = parts.join("/");
  return rel.startsWith("projects/") ? rel : null;
}

export async function buildHistoryZip(ctx: WorkerContext, images: HistoryImage[]): Promise<Response> {
  const used = new Set<string>();
  const entries: ZipEntry[] = [];
  let total = 0;
  for (const item of images) {
    const rel = imageKey(item.image.url);
    if (!rel) continue;
    const key = assetKey(rel);
    const head = await ctx.media.head(key);
    if (!head) continue; // the object expired (72h lifecycle); the rest still downloads
    const ext = extname(rel) || ".png";
    const dir = `${segment(item.projectName)}/${segment(item.taskName)}`;
    const base = `${item.runId}_${segment(item.modelKey)}-${item.imageIndex + 1}`;
    let name = `${dir}/${base}${ext}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${dir}/${base}-${n}${ext}`;
    used.add(name.toLowerCase());
    entries.push({
      name,
      read: async () => {
        const obj = await ctx.media.get(key);
        // Expired between head and read: archive an empty file rather than break the stream.
        return obj ? new Uint8Array(await obj.arrayBuffer()) : new Uint8Array(0);
      },
    });
    total += head.size;
  }
  if (!entries.length) throw new HttpError(404, "No images match these filters");
  if (entries.length > ZIP_MAX_ENTRIES || total > ZIP_MAX_BYTES) {
    throw new HttpError(413, "Too many images for one ZIP; narrow the filters");
  }
  return new Response(zipStream(entries), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="history-images-${timestamp(new Date())}.zip"`,
      "cache-control": "no-store",
    },
  });
}

