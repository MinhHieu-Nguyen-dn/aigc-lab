/** Image + video catalog endpoints; validation is shared with the Bun server. */
import { json, readJsonObject } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import type { WorkerContext } from "../context.ts";
import { getCatalog, saveCatalog, getVideoCatalog, saveVideoCatalog } from "../store/catalog.ts";

export function registerCatalogRoutes(router: Router<WorkerContext>): void {
  router
    .add("GET", "/api/catalog", async (_req, _p, ctx) => json(await getCatalog(ctx)))
    .add("PUT", "/api/catalog", async (req, _p, ctx) => json(await saveCatalog(ctx, await readJsonObject(req))))
    .add("GET", "/api/video-catalog", async (_req, _p, ctx) => json(await getVideoCatalog(ctx)))
    .add("PUT", "/api/video-catalog", async (req, _p, ctx) => json(await saveVideoCatalog(ctx, await readJsonObject(req))));
}
