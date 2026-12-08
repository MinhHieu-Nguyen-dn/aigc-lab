/**
 * Aidge routes: auth settings + probe, supported languages, and image/video translation jobs.
 * Responses only ever contain masked keys; recorded requests show "<API key hidden>".
 * Job creation returns 202 with status "running"; the upstream work continues in the background.
 */
import { saveAidgeAuthFromBody, testAidgeAuthFromBody } from "../aidge-auth-service.ts";
import { aidgeAuthView, deleteAidgeAuth } from "../aidge-auth-store.ts";
import { languageCatalog } from "../aidge-languages.ts";
import { json, readJsonObject } from "../http-utils.ts";
import type { Router } from "../router.ts";
import { getTranslationJob, listTranslationJobs } from "../translation-job-store.ts";
import {
  deleteTranslationJob, parseKindFilter, startImageTranslation, startVideoTranslation,
} from "../translation-job-service.ts";

export function registerAidgeTranslationRoutes(router: Router): void {
  router
    .add("GET", "/api/aidge/credentials", (_req, _p, ctx) => json(aidgeAuthView(ctx.imagesDir)))
    .add("PUT", "/api/aidge/credentials", async (req, _p, ctx) => json(await saveAidgeAuthFromBody(ctx, await readJsonObject(req))))
    .add("POST", "/api/aidge/credentials/test", async (req, _p, ctx) => json(await testAidgeAuthFromBody(ctx, await readJsonObject(req))))
    .add("DELETE", "/api/aidge/credentials", (_req, _p, ctx) => {
      deleteAidgeAuth(ctx.imagesDir);
      return json(aidgeAuthView(ctx.imagesDir));
    })
    .add("GET", "/api/aidge/languages", () => json(languageCatalog()))
    .add("POST", "/api/translations/image", async (req, _p, ctx) => json(startImageTranslation(ctx, await readJsonObject(req)), 202))
    .add("POST", "/api/translations/video", async (req, _p, ctx) => json(startVideoTranslation(ctx, await readJsonObject(req)), 202))
    .add("GET", "/api/translations", (req, _p, ctx) => {
      const kind = parseKindFilter(new URL(req.url).searchParams.get("kind"));
      return json({ jobs: listTranslationJobs(ctx, kind) });
    })
    .add("GET", "/api/translations/:id", (_req, p, ctx) => json(getTranslationJob(ctx, p.id)))
    .add("DELETE", "/api/translations/:id", (_req, p, ctx) => {
      deleteTranslationJob(ctx, p.id);
      return json({ deleted: true });
    });
}
