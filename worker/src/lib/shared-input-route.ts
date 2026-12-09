/**
 * `GET /shared/<uuid>.<ext>?exp=…&sig=…`: the one public (no login) route. It serves a translation
 * input from R2 only when the signature, expiry and object name check out, so Aidge can download
 * the file. Every failure is the same 404: no oracle for guessing names or signatures.
 */
import { errorResponse } from "./http.ts";
import { serveR2 } from "./r2.ts";
import { SHARED_PREFIX, verifySharedLink } from "./shared-link-signing.ts";
import type { WorkerContext } from "../context.ts";

export const isSharedPath = (pathname: string): boolean => pathname.startsWith(SHARED_PREFIX);

export async function serveSharedInput(ctx: WorkerContext, req: Request, url: URL): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return errorResponse(405, "Method not allowed");
  const name = url.pathname.slice(SHARED_PREFIX.length);
  const ok = await verifySharedLink(ctx.env.ACCESS_PASSWORD ?? "", name, url.searchParams.get("exp"), url.searchParams.get("sig"));
  if (!ok) return errorResponse(404, "Not found");
  // A signed link is a bearer secret: keep it out of shared caches and referrers.
  const res = await serveR2(ctx.media, `assets/translation-inputs/${name}`, req.headers.get("range"), "private, no-store");
  if (!res) return errorResponse(404, "Not found");
  res.headers.set("referrer-policy", "no-referrer");
  if (req.method !== "HEAD") return res;
  await res.body?.cancel().catch(() => undefined); // headers only: do not leave the R2 stream pumping
  return new Response(null, { status: res.status, headers: res.headers });
}
