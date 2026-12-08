/** Model registry (providers + image, video and translation catalogs), compile preview (by task kind) and run endpoints. */
import { getCatalog, saveCatalog } from "../catalog-store.ts";
import { json, readJsonObject } from "../http-utils.ts";
import { MODEL_PROVIDERS } from "../model-providers.ts";
import { getTask } from "../project-task-store.ts";
import type { Router } from "../router.ts";
import { getRun, listRuns } from "../run-store.ts";
import { startRun } from "../runner.ts";
import { compileTask, toCompileResponse } from "../task-compile-service.ts";
import { getTranslationCatalog, saveTranslationCatalog } from "../translation-catalog-store.ts";
import { getVideoCatalog, saveVideoCatalog } from "../video-catalog-store.ts";
import { compileVideoTask, toVideoCompileResponse } from "../video-compile-service.ts";

export function registerCatalogCompileRunRoutes(router: Router): void {
  router
    .add("GET", "/api/model-providers", () => json({ providers: MODEL_PROVIDERS }))
    .add("GET", "/api/translation-catalog", (_req, _p, ctx) => json(getTranslationCatalog(ctx.db)))
    .add("PUT", "/api/translation-catalog", async (req, _p, ctx) => json(saveTranslationCatalog(ctx.db, await readJsonObject(req))))
    .add("GET", "/api/catalog", (_req, _p, ctx) => json(getCatalog(ctx.db)))
    .add("PUT", "/api/catalog", async (req, _p, ctx) => json(saveCatalog(ctx.db, await readJsonObject(req))))
    .add("GET", "/api/video-catalog", (_req, _p, ctx) => json(getVideoCatalog(ctx.db)))
    .add("PUT", "/api/video-catalog", async (req, _p, ctx) => json(saveVideoCatalog(ctx.db, await readJsonObject(req))))
    .add("POST", "/api/tasks/:tid/compile", async (req, p, ctx) => {
      const body = await readJsonObject(req);
      if (getTask(ctx, p.tid).kind === "video") return json(toVideoCompileResponse(compileVideoTask(ctx, p.tid, body.models)));
      return json({ kind: "image", ...toCompileResponse(compileTask(ctx, p.tid, body.models)) });
    })
    .add("POST", "/api/tasks/:tid/runs", async (req, p, ctx) => {
      const body = await readJsonObject(req);
      return json(startRun(ctx, p.tid, body.models), 202);
    })
    .add("GET", "/api/tasks/:tid/runs", (_req, p, ctx) => {
      getTask(ctx, p.tid);
      return json(listRuns(ctx, p.tid));
    })
    .add("GET", "/api/runs/:rid", (_req, p, ctx) => json(getRun(ctx, p.rid)));
}
