/**
 * Aidge translation routes (Worker port of src/server/routes/aidge-translation-routes.ts minus
 * the credential endpoints, which live in routes/credentials.ts): languages, image/video job
 * creation (202, status "running"; work happens on step/cron), list/get/delete, and the
 * Worker-only POST /:id/step that drives one unit of work synchronously. GET of a running
 * video job schedules a quick poll via waitUntil. Responses never contain the API key.
 */
import { languageCatalog } from "../../../src/server/aidge-languages.ts";
import type { Router } from "../../../src/server/router.ts";
import { json, readJsonObject } from "../lib/http.ts";
import type { WorkerContext } from "../context.ts";
import { getTranslationJob, listTranslationJobs } from "../store/translations.ts";
import { advanceTranslationJob, deleteTranslationJob, parseKindFilter, startTranslation } from "../translation/engine.ts";
import { pollVideoJobOnRead } from "../translation/poller.ts";

export function registerTranslationRoutes(router: Router<WorkerContext>): void {
  router
    .add("GET", "/api/aidge/languages", () => json(languageCatalog()))
    .add("POST", "/api/translations/image", async (req, _p, ctx) => json(await startTranslation(ctx, "image", await readJsonObject(req)), 202))
    .add("POST", "/api/translations/video", async (req, _p, ctx) => json(await startTranslation(ctx, "video", await readJsonObject(req)), 202))
    .add("GET", "/api/translations", async (req, _p, ctx) => {
      const kind = parseKindFilter(new URL(req.url).searchParams.get("kind"));
      return json({ jobs: await listTranslationJobs(ctx, kind) });
    })
    .add("GET", "/api/translations/:id", async (_req, p, ctx) => {
      const job = await getTranslationJob(ctx, p.id!);
      if (job.status === "running" && job.kind === "video" && job.upstreamTaskId) {
        ctx.waitUntil(pollVideoJobOnRead(ctx, job.id).catch(() => undefined));
      }
      return json(job);
    })
    .add("POST", "/api/translations/:id/step", async (_req, p, ctx) => json(await advanceTranslationJob(ctx, p.id!)))
    .add("DELETE", "/api/translations/:id", async (_req, p, ctx) => {
      await deleteTranslationJob(ctx, p.id!);
      return json({ deleted: true });
    });
}
