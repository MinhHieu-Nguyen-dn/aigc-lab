/**
 * Credentials on the Worker are server-managed (Worker secrets): reads return masked views
 * with managed:true, writes are refused with a clear message, and the no-cost probe uses the
 * stored server key. No endpoint ever returns a key.
 */
import { probeEndpoint } from "../../../src/server/model-client.ts";
import { maskKey } from "../../../src/server/key-masking.ts";
import { HttpError, json, readJsonObject } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import type { WorkerContext } from "../context.ts";
import { modelStudioAuth, aidgeAuth } from "../context.ts";
import { getCatalog } from "../store/catalog.ts";
import { getProject } from "../store/projects.ts";

const MANAGED_MESSAGE = "Credentials are managed by the server on this deployment (Worker secrets). Edit them with wrangler secret put, not here.";

function managedView(ctx: WorkerContext) {
  const auth = modelStudioAuth(ctx);
  const entry = auth ? { endpoint: auth.endpoint, apiKeyMasked: maskKey(auth.apiKey), hasKey: true } : null;
  return { global: entry, effective: entry ? { ...entry, source: "global" } : null, managed: true };
}

export function registerCredentialRoutes(router: Router<WorkerContext>): void {
  router
    .add("GET", "/api/credentials", (_req, _p, ctx) => json(managedView(ctx)))
    .add("PUT", "/api/credentials", () => { throw new HttpError(400, MANAGED_MESSAGE); })
    .add("POST", "/api/credentials/test", async (req, _p, ctx) => {
      const body = await readJsonObject(req);
      if (typeof body.projectId === "string" && body.projectId) await getProject(ctx, body.projectId);
      const auth = modelStudioAuth(ctx);
      if (!auth) return json({ ok: false, kind: "invalid_key", message: "No credentials configured on the server", latencyMs: 0 });
      const model = (await getCatalog(ctx)).models[0]?.apiModel ?? "qwen-image-3.0";
      return json(await probeEndpoint(auth.endpoint, auth.apiKey, model));
    })
    .add("GET", "/api/projects/:pid/credentials", async (_req, p, ctx) => {
      await getProject(ctx, p.pid!);
      return json({ ...managedView(ctx), project: null });
    })
    .add("PUT", "/api/projects/:pid/credentials", () => { throw new HttpError(400, MANAGED_MESSAGE); })
    .add("DELETE", "/api/projects/:pid/credentials", () => { throw new HttpError(400, MANAGED_MESSAGE); })
    // Aidge credentials are managed the same way; the view mirrors the Bun masked shape.
    .add("GET", "/api/aidge/credentials", (_req, _p, ctx) => {
      const conn = aidgeAuth(ctx);
      return json({ endpoint: conn.endpoint, apiKeyMasked: maskKey(conn.apiKey), hasKey: !!conn.apiKey, source: conn.apiKey ? "env" : "none", authMode: conn.authMode, managed: true });
    })
    .add("PUT", "/api/aidge/credentials", () => { throw new HttpError(400, MANAGED_MESSAGE); })
    .add("DELETE", "/api/aidge/credentials", () => { throw new HttpError(400, MANAGED_MESSAGE); })
    .add("POST", "/api/aidge/credentials/test", async (_req, _p, ctx) => {
      const { probeAidge } = await import("../../../src/server/aidge-client.ts");
      const conn = aidgeAuth(ctx);
      return json(await probeAidge(conn.endpoint, conn.apiKey, conn.authMode));
    });
}
