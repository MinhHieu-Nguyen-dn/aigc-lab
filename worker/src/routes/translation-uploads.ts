/**
 * `POST /api/translation-uploads/:kind` (raw body) → `{url, expiresAt}`; behind the login gate like
 * every other API route. The returned link is served by the public signed-link route.
 */
import { json } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import type { WorkerContext } from "../context.ts";
import { uploadTranslationInput } from "../translation/input-upload.ts";

export function registerTranslationUploadRoutes(router: Router<WorkerContext>): void {
  router.add("POST", "/api/translation-uploads/:kind", async (req, p, ctx) => {
    try {
      return json(await uploadTranslationInput(ctx, req, p.kind!), 201);
    } catch (err) {
      // Release an unread body before the error response so no read outlives it.
      await req.body?.cancel().catch(() => undefined);
      throw err;
    }
  });
}
