/**
 * Image rating (like/dislike), cross-run image history and the model leaderboard (port of
 * image-rating-history-routes.ts + leaderboard-routes.ts). The History ZIP is built in the
 * browser on Workers (capabilities.historyZip = "client"); there is no server ZIP route here.
 */
import type { Router } from "../../../src/server/router.ts";
import { parseBooleanFilter, parseRatingFilter, type HistoryFilters } from "../../../src/server/image-history-store.ts";
import { parseLeaderboardQuery } from "../../../src/server/leaderboard-store.ts";
import { HttpError, json, readJsonObject } from "../lib/http.ts";
import type { WorkerContext } from "../context.ts";
import { parseRating, setImageRating } from "../store/ratings.ts";
import { listImageHistory } from "../store/history.ts";
import { getLeaderboard } from "../store/leaderboard.ts";

/** The History filters carried by a query string (shared by the list and the ZIP download). */
function historyFilters(q: URLSearchParams): HistoryFilters {
  return {
    projectIds: q.getAll("projectId").filter(Boolean),
    taskIds: q.getAll("taskId").filter(Boolean),
    promptExtend: parseBooleanFilter("promptExtend", q.get("promptExtend")),
    modelKey: q.get("model") || undefined,
    rating: parseRatingFilter(q.get("rating")),
  };
}

export function registerRatingsHistoryRoutes(router: Router<WorkerContext>): void {
  router
    .add("PUT", "/api/runs/:rid/results/:modelKey/images/:idx/rating", async (req, p, ctx) => {
      if (!/^\d+$/.test(p.idx!)) throw new HttpError(404, "Image not found");
      const body = await readJsonObject(req);
      if (!("rating" in body)) throw new HttpError(400, "'rating' is required (\"like\", \"dislike\" or null)");
      const rating = await setImageRating(ctx, p.rid!, p.modelKey!, Number(p.idx), parseRating(body.rating));
      return json({ runId: p.rid, modelKey: p.modelKey, imageIndex: Number(p.idx), rating });
    })
    .add("GET", "/api/history", async (req, _p, ctx) => json(await listImageHistory(ctx, historyFilters(new URL(req.url).searchParams))))
    .add("GET", "/api/leaderboard", async (req, _p, ctx) => json(await getLeaderboard(ctx, parseLeaderboardQuery(new URL(req.url).searchParams))));
}
