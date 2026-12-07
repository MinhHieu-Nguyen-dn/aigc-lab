/**
 * Like/dislike ratings in D1 (async port of src/server/image-rating-store.ts).
 * Images and videos share one index space per result.
 */
import type { ModelResult } from "../../../src/server/run-store.ts";
import { HttpError } from "../lib/http.ts";
import { all, first, run, nowIso } from "../lib/d1.ts";
import type { WorkerContext } from "../context.ts";

export type ImageRating = "like" | "dislike";

export function parseRating(value: unknown): ImageRating | null {
  if (value === null || value === undefined) return null;
  if (value === "like" || value === "dislike") return value;
  throw new HttpError(400, "'rating' must be \"like\", \"dislike\" or null");
}

export async function setImageRating(ctx: WorkerContext, runId: string, modelKey: string, index: number, rating: ImageRating | null): Promise<ImageRating | null> {
  const row = await first<{ data: string }>(ctx.db, "SELECT data FROM run_results WHERE run_id = ? AND model_key = ?", runId, modelKey);
  if (!row) throw new HttpError(404, "Run result not found");
  const result = JSON.parse(row.data) as ModelResult;
  const count = result.videos?.length ? result.videos.length : result.images.length;
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new HttpError(404, result.videos?.length ? "Video not found" : "Image not found");
  if (rating === null) {
    await run(ctx.db, "DELETE FROM image_ratings WHERE run_id = ? AND model_key = ? AND img_idx = ?", runId, modelKey, index);
  } else {
    await run(ctx.db,
      `INSERT INTO image_ratings (run_id, model_key, img_idx, rating, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (run_id, model_key, img_idx) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at`,
      runId, modelKey, index, rating, nowIso());
  }
  return rating;
}

/** Ratings of one run keyed `${modelKey}#${index}`. */
export async function ratingsForRun(ctx: WorkerContext, runId: string): Promise<Map<string, ImageRating>> {
  const rows = await all<{ model_key: string; img_idx: number; rating: ImageRating }>(
    ctx.db, "SELECT model_key, img_idx, rating FROM image_ratings WHERE run_id = ?", runId);
  return new Map(rows.map((r) => [`${r.model_key}#${r.img_idx}`, r.rating]));
}
