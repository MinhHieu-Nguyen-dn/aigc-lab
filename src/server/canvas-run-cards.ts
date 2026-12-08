/**
 * Gallery card builders for recorded canvas runs (pure): meta.json when valid, otherwise a card
 * derived from run.json, with size caps so one huge recording cannot stall the gallery.
 * Shared by the Bun gallery (file sizes) and the Cloudflare Worker R2 gallery (object sizes).
 */
import { isRecord } from "./http-utils.ts";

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
export const MAX_META_BYTES = 2 * 1024 * 1024;
/** run.json fallback parsing is skipped above this size so one huge file cannot stall the gallery. */
export const MAX_RUN_PARSE_BYTES = 8 * 1024 * 1024;
const str = (v: unknown, max = 300): string => (typeof v === "string" ? v.slice(0, max) : "");
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Gallery card from meta.json written by the canvas; only known fields, sizes bounded. */
export function cardFromMeta(runId: string, meta: Record<string, unknown>, fallbackAt: number): CanvasRunCard {
  const thumb = str(meta.thumb, MAX_THUMB_CHARS);
  return {
    runId, title: str(meta.title) || runId, product: str(meta.product), savedAt: finite(meta.savedAt) ?? fallbackAt,
    complete: meta.complete === true, totalMs: finite(meta.totalMs) ?? 0, cost: finite(meta.cost),
    video: str(meta.video, 100), mode: str(meta.mode, 20), lang: str(meta.lang, 5) || "en",
    thumb: /^data:image\/(png|jpeg|webp);base64,/.test(thumb) ? thumb : null,
  };
}

/** Card derived from run.json when meta.json is missing or unreadable. */
export function cardFromRun(runId: string, run: Record<string, unknown>, fallbackAt: number): CanvasRunCard {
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


/** Minimal card for a run whose run.json is too large to parse for the gallery. */
export function bareCard(runId: string, savedAt: number): CanvasRunCard {
  return { runId, title: runId, product: "", savedAt, complete: false, totalMs: 0, cost: null, video: "", mode: "", lang: "en", thumb: null };
}

/** Inputs for the shared card decision: sizes come from stat (Bun) or R2 head/list (Worker). */
export interface RunCardSources {
  runId: string;
  runSize: number;
  fallbackAt: number;
  metaSize: number | null;
  readMeta: () => Promise<unknown>;
  readRun: () => Promise<unknown>;
}

/**
 * The one card decision both galleries use: meta.json wins when present, small enough and valid;
 * an oversized run.json is listed with a bare card instead of being parsed; otherwise the card is
 * derived from run.json. Readers return null when the file is missing or unreadable.
 */
export async function runCardFromFiles(s: RunCardSources): Promise<CanvasRunCard | null> {
  if (s.metaSize !== null && s.metaSize <= MAX_META_BYTES) {
    const meta = await s.readMeta();
    if (isRecord(meta) && meta.runId === s.runId) return cardFromMeta(s.runId, meta, s.fallbackAt);
  }
  if (s.runSize > MAX_RUN_PARSE_BYTES) return bareCard(s.runId, s.fallbackAt);
  const run = await s.readRun();
  return isRecord(run) ? cardFromRun(s.runId, run, s.fallbackAt) : null;
}
