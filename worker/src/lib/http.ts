/**
 * HTTP helpers for Worker routes: the same pure JSON/error/body utilities the Bun server
 * uses (shared module), plus the framing protection applied to every response.
 */
export { HttpError, json, errorResponse, readJsonObject, requireName, isRecord, originOf } from "../../../src/server/http-utils.ts";

/** Stops other sites from framing the UI (clickjacking the run/delete buttons). */
export function withFramingProtection(res: Response): Response {
  res.headers.set("x-frame-options", "DENY");
  res.headers.set("content-security-policy", "frame-ancestors 'none'");
  return res;
}
