/**
 * Per-request Worker context: bindings, background-work lifetime and the server-managed
 * credentials resolved from Worker secrets. No module-level mutable state.
 */
import { normaliseEndpoint } from "../../src/server/endpoint-normalisation.ts";
import {
  AIDGE_DEFAULT_AUTH_MODE, AIDGE_DEFAULT_ENDPOINT, isAidgeAuthMode, type AidgeConnection,
} from "../../src/server/aidge-request-builder.ts";

export interface WorkerContext {
  env: Env;
  db: D1Database;
  media: R2Bucket;
  /** Ties background work to the request lifetime (<=30s after the response on Free). */
  waitUntil(p: Promise<unknown>): void;
}

export function makeContext(env: Env, exec: ExecutionContext): WorkerContext {
  return { env, db: env.DB, media: env.MEDIA, waitUntil: (p) => exec.waitUntil(p) };
}

export interface ModelStudioAuth {
  endpoint: string;
  apiKey: string;
  /** scheme://host of the saved endpoint; every upstream call goes there. */
  origin: string;
}

/** Model Studio credentials from Worker secrets; null when unset or malformed. */
export function modelStudioAuth(ctx: WorkerContext): ModelStudioAuth | null {
  const raw = ctx.env.MODEL_STUDIO_ENDPOINT;
  const apiKey = ctx.env.MODEL_STUDIO_API_KEY;
  if (!raw || !apiKey) return null;
  try {
    const endpoint = normaliseEndpoint(raw);
    return { endpoint, apiKey, origin: new URL(endpoint).origin };
  } catch {
    return null;
  }
}

/** Aidge connection from Worker secrets (endpoint/authMode fall back to the documented defaults). */
export function aidgeAuth(ctx: WorkerContext): AidgeConnection {
  const endpoint = ctx.env.AIDGE_ENDPOINT?.trim() || AIDGE_DEFAULT_ENDPOINT;
  const authMode = isAidgeAuthMode(ctx.env.AIDGE_AUTH_MODE) ? ctx.env.AIDGE_AUTH_MODE : AIDGE_DEFAULT_AUTH_MODE;
  return { endpoint, apiKey: ctx.env.AIDGE_API_KEY?.trim() ?? "", authMode };
}
