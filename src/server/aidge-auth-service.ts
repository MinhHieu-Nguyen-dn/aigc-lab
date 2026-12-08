/**
 * Aidge auth use-cases behind the HTTP routes: save (with probe + auth-mode detection) and test.
 * A key is only ever sent to the endpoint origin it belongs to; responses carry masked keys only.
 */
import type { AppContext } from "./app-context.ts";
import { probeAidge, type AidgeTestResult } from "./aidge-client.ts";
import {
  aidgeAuthView, defaultAidgeEndpoint, envAidgeKey, loadAidgeAuth, normaliseAidgeEndpoint, resolveAidgeConnection, saveAidgeAuth,
  type AidgeAuthView,
} from "./aidge-auth-store.ts";
import { AIDGE_DEFAULT_AUTH_MODE } from "./aidge-request-builder.ts";
import { HttpError } from "./http-utils.ts";
import { sameOrigin } from "./model-studio-auth-store.ts";

export const CHANGED_HOST_MESSAGE =
  "The endpoint host differs from the one the stored Aidge API key belongs to. Enter the API key again; a stored key is never sent to a different host.";

/** Optional key from a request body; "" or absent means "keep stored". */
function optionalKey(body: Record<string, unknown>): string | undefined {
  const key = body.apiKey;
  if (key === undefined || key === null || key === "") return undefined;
  if (typeof key !== "string") throw new HttpError(400, "'apiKey' must be a string");
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > 512 || /\s/.test(trimmed)) throw new HttpError(400, "'apiKey' must be a non-empty token without whitespace");
  return trimmed;
}

/** Endpoint from the body when given, else undefined. */
function optionalEndpoint(body: Record<string, unknown>): string | undefined {
  if (body.endpoint === undefined || body.endpoint === null || body.endpoint === "") return undefined;
  if (typeof body.endpoint !== "string") throw new HttpError(400, "'endpoint' must be a string");
  return normaliseAidgeEndpoint(body.endpoint);
}

export async function saveAidgeAuthFromBody(
  ctx: AppContext,
  body: Record<string, unknown>,
): Promise<{ saved: true; credentials: AidgeAuthView; test: AidgeTestResult }> {
  const stored = loadAidgeAuth(ctx.imagesDir);
  const endpoint = optionalEndpoint(body) ?? stored?.endpoint ?? defaultAidgeEndpoint();
  const newKey = optionalKey(body);
  const keptKey = stored?.apiKey && sameOrigin(endpoint, stored.endpoint) ? stored.apiKey : undefined;
  if (newKey === undefined && keptKey === undefined && stored?.apiKey) throw new HttpError(400, CHANGED_HOST_MESSAGE);
  // The env fallback key is bound to the env/default endpoint, never to a host typed into settings.
  if (newKey === undefined && keptKey === undefined && envAidgeKey() && !sameOrigin(endpoint, defaultAidgeEndpoint())) {
    throw new HttpError(400, CHANGED_HOST_MESSAGE);
  }
  const apiKey = newKey ?? keptKey ?? "";
  const preferred = stored?.authMode ?? AIDGE_DEFAULT_AUTH_MODE;
  // Without a stored key the env fallback (same origin, checked above) is what will be used, so that is what gets probed.
  const probeKey = apiKey || envAidgeKey();
  const test = await probeAidge(endpoint, probeKey, preferred);
  saveAidgeAuth(ctx.imagesDir, { endpoint, apiKey, authMode: test.ok && test.authMode ? test.authMode : preferred });
  return { saved: true, credentials: aidgeAuthView(ctx.imagesDir), test };
}

export async function testAidgeAuthFromBody(ctx: AppContext, body: Record<string, unknown>): Promise<AidgeTestResult> {
  const base = resolveAidgeConnection(ctx.imagesDir);
  const endpoint = optionalEndpoint(body) ?? base.endpoint;
  const newKey = optionalKey(body);
  const reusable = base.apiKey && sameOrigin(endpoint, base.endpoint) ? base.apiKey : undefined;
  if (newKey === undefined && reusable === undefined && base.apiKey) {
    return { ok: false, kind: "invalid_key", message: CHANGED_HOST_MESSAGE, latencyMs: 0 };
  }
  return probeAidge(endpoint, newKey ?? reusable ?? "", base.authMode);
}
