/**
 * HTTP helpers for Worker routes: the same pure JSON/error/body utilities the Bun server
 * uses (shared module), plus the framing protection applied to every response.
 */
export { HttpError, json, errorResponse, readJsonObjectCapped, requireName, isRecord, originOf } from "../../../src/server/http-utils.ts";
import { readJsonObjectCapped } from "../../../src/server/http-utils.ts";

/**
 * Every Worker JSON body goes through the shared capped reader: an authenticated paste
 * accident must not buffer 100 MB into the 128 MB isolate. 2 MB is far above any real
 * prompt/catalog payload and keeps JSON.parse inside the Free CPU budget.
 */
export const JSON_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
export const readJsonBody = (req: Request): Promise<Record<string, unknown>> =>
  readJsonObjectCapped(req, JSON_BODY_LIMIT_BYTES);

/** Stops other sites from framing the UI (clickjacking the run/delete buttons). */
export function withFramingProtection(res: Response): Response {
  // Asset responses carry immutable headers; rebuild before adding security headers.
  const out = new Response(res.body, res);
  out.headers.set("x-frame-options", "DENY");
  out.headers.set("content-security-policy", "frame-ancestors 'none'");
  return out;
}
