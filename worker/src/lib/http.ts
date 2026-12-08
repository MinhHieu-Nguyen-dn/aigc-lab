/**
 * HTTP helpers for Worker routes: the same pure JSON/error/body utilities the Bun server
 * uses (shared module), plus the framing protection applied to every response.
 */
export { HttpError, json, errorResponse, readJsonObject, readJsonObjectCapped, requireName, isRecord, originOf } from "../../../src/server/http-utils.ts";

/** Stops other sites from framing the UI (clickjacking the run/delete buttons). */
export function withFramingProtection(res: Response): Response {
  // Asset responses carry immutable headers; rebuild before adding security headers.
  const out = new Response(res.body, res);
  out.headers.set("x-frame-options", "DENY");
  out.headers.set("content-security-policy", "frame-ancestors 'none'");
  return out;
}
