/** Raw-body uploads of the slow-down flow: the slowed reference before a run, the restored video after it. */
import { json } from "../http-utils.ts";
import type { Router } from "../router.ts";
import { saveRestoredVideo, saveSlowInput } from "../video-slow-down-files.ts";

export function registerVideoSlowDownRoutes(router: Router): void {
  router
    .add("POST", "/api/tasks/:tid/slow-input", async (req, p, ctx) => json(await saveSlowInput(ctx, p.tid, req), 201))
    .add("POST", "/api/runs/:rid/results/:modelKey/final", async (req, p, ctx) => json(await saveRestoredVideo(ctx, p.rid, p.modelKey, req)));
}
