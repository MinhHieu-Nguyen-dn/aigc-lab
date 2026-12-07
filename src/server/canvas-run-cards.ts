/**
 * Gallery card builders for recorded canvas runs (pure): meta.json when valid, otherwise a card
 * derived from run.json. Shared by the Bun gallery and the Cloudflare Worker R2 gallery.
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

