/**
 * Read side of the ad canvas:
 *  - the run registry for the gallery/presenter, built from `<imagesDir>/canvas/<runId>/` on every
 *    request (meta.json when valid, otherwise a card derived from run.json);
 *  - `/canvas/output/<runId>/<file>` with single byte-range support so videos seek;
 *  - the static pages under `public/canvas/` (`/canvas/`, `/canvas/presenter`, `/canvas/demos`).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { AppContext } from "./app-context.ts";
import { errorResponse, isRecord } from "./http-utils.ts";
import { cardFromMeta, cardFromRun, type CanvasRunCard } from "./canvas-run-cards.ts";

export type { CanvasRunCard } from "./canvas-run-cards.ts";
import { canvasRoot, isFileName, isRunId, runFile } from "./canvas-paths.ts";
import { safeResolve } from "./paths.ts";

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function mtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** GET /canvas/api/runs -> `{runs: CanvasRunCard[]}`, newest first. */
export function listCanvasRuns(ctx: AppContext): { runs: CanvasRunCard[] } {
  let names: string[];
  try {
    names = readdirSync(canvasRoot(ctx.imagesDir));
  } catch {
    return { runs: [] };
  }
  const runs: CanvasRunCard[] = [];
  for (const runId of names.filter(isRunId)) {
    const runPath = runFile(ctx.imagesDir, runId, "run.json");
    const metaPath = runFile(ctx.imagesDir, runId, "meta.json");
    // run.json is what the gallery and presenter replay; a folder without it is not listed
    const fallbackAt = mtimeMs(runPath);
    if (!fallbackAt) continue;
    const meta = readJson(metaPath);
    if (isRecord(meta) && meta.runId === runId) runs.push(cardFromMeta(runId, meta, fallbackAt));
    else {
      const run = readJson(runPath);
      if (isRecord(run)) runs.push(cardFromRun(runId, run, fallbackAt));
    }
  }
  runs.sort((a, b) => b.savedAt - a.savedAt);
  return { runs };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** File response honouring one `bytes=` range (416 when unsatisfiable). */
export function rangedFileResponse(path: string, cache: string, range: string | null): Response {
  const headers: Record<string, string> = { "cache-control": cache, "x-content-type-options": "nosniff", "accept-ranges": "bytes" };
  const file = Bun.file(path);
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (!m || (!m[1] && !m[2])) return new Response(file, { headers });
  const size = file.size;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
  headers["content-range"] = `bytes ${start}-${end}/${size}`;
  if (file.type) headers["content-type"] = file.type;
  return new Response(file.slice(start, end + 1), { status: 206, headers });
}

/** GET /canvas/output/<runId>/<file>: strict names only, so nothing outside the run folder is reachable. */
export function serveCanvasOutput(ctx: AppContext, runId: string, file: string, range: string | null): Response {
  if (!isRunId(runId) || !isFileName(file)) return errorResponse(404, "File not found");
  const path = runFile(ctx.imagesDir, runId, file);
  return isFile(path) ? rangedFileResponse(path, "no-cache", range) : errorResponse(404, "File not found");
}

const PAGES: Record<string, string> = { "": "index.html", "index.html": "index.html", presenter: "presenter.html", demos: "demos.html" };

/** GET /canvas/<sub>: pages by clean name, other assets from public/canvas; never an SPA fallback. */
export function serveCanvasStatic(ctx: AppContext, sub: string): Response {
  const root = join(ctx.publicDir, "canvas");
  const target = safeResolve(root, PAGES[sub] ?? sub);
  if (!target || !isFile(target)) return errorResponse(404, "Not found");
  return rangedFileResponse(target, "no-cache", null);
}
