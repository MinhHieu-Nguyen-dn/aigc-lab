/**
 * Read side of the ad canvas:
 *  - the run registry for the gallery/presenter, built from `<imagesDir>/canvas/<runId>/`
 *    (meta.json when valid, otherwise a card derived from run.json). Cards are cached per run
 *    and re-read only when the files change, so a large recording never blocks every request;
 *  - `/canvas/output/<runId>/<file>` with single byte-range support so videos seek;
 *  - the static pages under `public/canvas/` (`/canvas/`, `/canvas/presenter`, `/canvas/demos`).
 */
import { statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AppContext } from "./app-context.ts";
import { errorResponse, isRecord } from "./http-utils.ts";
import { canvasRoot, isFileName, isRunId, runFile } from "./canvas-paths.ts";
import { safeResolve } from "./paths.ts";

export interface CanvasRunCard {
  runId: string;
  title: string;
  product: string;
  savedAt: number;
  complete: boolean;
  totalMs: number;
  cost: number | null;
  video: string;
  mode: string;
  lang: string;
  thumb: string | null;
}

const MAX_THUMB_CHARS = 400_000;
/** meta.json carries a small thumbnail; anything bigger is not a gallery card. */
const MAX_META_BYTES = 2 * 1024 * 1024;
/** run.json fallback parsing is skipped above this size so one huge file cannot stall the gallery. */
const MAX_RUN_PARSE_BYTES = 8 * 1024 * 1024;
const str = (v: unknown, max = 300): string => (typeof v === "string" ? v.slice(0, max) : "");
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

interface FileStat { mtimeMs: number; size: number }

async function statOf(path: string): Promise<FileStat | null> {
  try {
    const s = await stat(path);
    return s.isFile() ? { mtimeMs: s.mtimeMs, size: s.size } : null;
  } catch {
    return null;
  }
}

/** Gallery card from meta.json written by the canvas; only known fields, sizes bounded. */
function cardFromMeta(runId: string, meta: Record<string, unknown>, fallbackAt: number): CanvasRunCard {
  const thumb = str(meta.thumb, MAX_THUMB_CHARS);
  return {
    runId, title: str(meta.title) || runId, product: str(meta.product), savedAt: finite(meta.savedAt) ?? fallbackAt,
    complete: meta.complete === true, totalMs: finite(meta.totalMs) ?? 0, cost: finite(meta.cost),
    video: str(meta.video, 100), mode: str(meta.mode, 20), lang: str(meta.lang, 5) || "en",
    thumb: /^data:image\/(png|jpeg|webp);base64,/.test(thumb) ? thumb : null,
  };
}

/** Card derived from run.json when meta.json is missing or unreadable. */
function cardFromRun(runId: string, run: Record<string, unknown>, fallbackAt: number): CanvasRunCard {
  const section = (k: string) => (isRecord(run[k]) ? run[k] : {});
  const brief = section("brief"), concept = section("concept"), video = section("video"), fin = section("final");
  const ran = isRecord(video.ran) ? video.ran : {};
  const title = isRecord(concept.data) ? str(concept.data.title) : "";
  const started = finite(concept.startedAt), finished = finite(fin.finishedAt);
  return {
    runId, title: title || str(brief.product) || runId, product: str(brief.product), savedAt: finished ?? fallbackAt,
    complete: fin.status === "done", totalMs: started && finished && finished > started ? finished - started : 0, cost: null,
    video: str(ran.model, 100) || str(video.model, 100), mode: str(ran.mode, 20) || str(video.mode, 20), lang: "en", thumb: null,
  };
}

/** Card cache per data dir + run, invalidated by the run.json/meta.json mtimes and sizes. */
const cardCache = new Map<string, { key: string; card: CanvasRunCard }>();

/** Minimal card for a run whose run.json is too large to parse for the gallery. */
function bareCard(runId: string, savedAt: number): CanvasRunCard {
  return { runId, title: runId, product: "", savedAt, complete: false, totalMs: 0, cost: null, video: "", mode: "", lang: "en", thumb: null };
}

async function buildCard(imagesDir: string, runId: string, runStat: FileStat, metaStat: FileStat | null): Promise<CanvasRunCard | null> {
  if (metaStat && metaStat.size <= MAX_META_BYTES) {
    const meta = await readJson(runFile(imagesDir, runId, "meta.json"));
    if (isRecord(meta) && meta.runId === runId) return cardFromMeta(runId, meta, runStat.mtimeMs);
  }
  if (runStat.size > MAX_RUN_PARSE_BYTES) return bareCard(runId, runStat.mtimeMs);
  const run = await readJson(runFile(imagesDir, runId, "run.json"));
  return isRecord(run) ? cardFromRun(runId, run, runStat.mtimeMs) : null;
}

/** GET /canvas/api/runs -> `{runs: CanvasRunCard[]}`, newest first. */
export async function listCanvasRuns(ctx: AppContext): Promise<{ runs: CanvasRunCard[] }> {
  let names: string[];
  try {
    names = await readdir(canvasRoot(ctx.imagesDir));
  } catch {
    return { runs: [] };
  }
  const runs: CanvasRunCard[] = [];
  const seen = new Set<string>();
  for (const runId of names.filter(isRunId)) {
    // run.json is what the gallery and presenter replay; a folder without it is not listed
    const runStat = await statOf(runFile(ctx.imagesDir, runId, "run.json"));
    if (!runStat) continue;
    const metaStat = await statOf(runFile(ctx.imagesDir, runId, "meta.json"));
    const cacheKey = `${ctx.imagesDir}\u0000${runId}`;
    seen.add(cacheKey);
    const key = `${runStat.mtimeMs}:${runStat.size}:${metaStat?.mtimeMs ?? 0}:${metaStat?.size ?? 0}`;
    const hit = cardCache.get(cacheKey);
    if (hit && hit.key === key) {
      runs.push(hit.card);
      continue;
    }
    const card = await buildCard(ctx.imagesDir, runId, runStat, metaStat);
    if (!card) continue;
    cardCache.set(cacheKey, { key, card });
    runs.push(card);
  }
  // Drop cards of runs that were deleted from this data dir.
  const prefix = `${ctx.imagesDir}\u0000`;
  for (const k of cardCache.keys()) if (k.startsWith(prefix) && !seen.has(k)) cardCache.delete(k);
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
