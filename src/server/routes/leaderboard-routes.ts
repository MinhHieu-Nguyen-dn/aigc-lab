/** Cross-run model leaderboard (image or video; scope all / project / task). */
import { json } from "../http-utils.ts";
import { getLeaderboard, parseLeaderboardQuery } from "../leaderboard-store.ts";
import type { Router } from "../router.ts";

export function registerLeaderboardRoutes(router: Router): void {
  router.add("GET", "/api/leaderboard", (req, _p, ctx) => json(getLeaderboard(ctx, parseLeaderboardQuery(new URL(req.url).searchParams))));
}
