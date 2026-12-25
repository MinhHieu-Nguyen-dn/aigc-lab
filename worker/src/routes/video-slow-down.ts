/** Slow-down uploads: the slowed reference before a run and the speed-restored result after it. */
import { json } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import type { WorkerContext } from "../context.ts";
import { saveRestoredVideo, saveSlowInput } from "../store/video-slow-down.ts";

/** Releases a body left unread by a rejected upload, so workerd never reads it after the response. */
async function releasingBody<T>(req: Request, handle: () => Promise<T>): Promise<T> {
  try {
    return await handle();
  } catch (err) {
    await req.body?.cancel().catch(() => undefined);
    throw err;
  }
}

export function registerVideoSlowDownRoutes(router: Router<WorkerContext>): void {
  router
    .add("POST", "/api/tasks/:tid/slow-input", async (req, p, ctx) =>
      json(await releasingBody(req, () => saveSlowInput(ctx, p.tid!, req)), 201))
    .add("POST", "/api/runs/:rid/results/:modelKey/final", async (req, p, ctx) =>
      json(await releasingBody(req, () => saveRestoredVideo(ctx, p.rid!, p.modelKey!, req))));
}
