/**
 * Model Studio proxy for the ad canvas (`/canvas/proxy/<path>`), Worker port. The browser
 * never holds a key: calls go to the origin of the saved endpoint (Worker secrets) with the
 * key added here. Only the shared allowlist paths and a few headers pass through, and the
 * key is scrubbed from every response body (streamed chat included).
 */
import { HttpError, json } from "../lib/http.ts";
import { modelStudioAuth, type ModelStudioAuth, type WorkerContext } from "../context.ts";
import { FORWARDED_REQUEST_HEADERS, isAllowedProxyPath, secretScrubber } from "../../../src/server/canvas-proxy-core.ts";

const UPSTREAM_TIMEOUT_MS = 10 * 60_000;

/** Saved credentials or 412 with the same guidance the Bun server shows. */
export function requireCanvasAuth(ctx: WorkerContext): ModelStudioAuth {
  const creds = modelStudioAuth(ctx);
  if (!creds) throw new HttpError(412, "No Model Studio credentials saved. Open Global settings in the main app and save an endpoint and API key.");
  return creds;
}

/** Forwards one canvas call to Model Studio with the saved key. `upstreamPath` includes the leading slash. */
export async function proxyModelStudio(ctx: WorkerContext, req: Request, upstreamPath: string, search: string): Promise<Response> {
  if (req.method !== "GET" && req.method !== "POST") throw new HttpError(405, "Method not allowed");
  if (!isAllowedProxyPath(upstreamPath)) throw new HttpError(403, "This Model Studio path is not allowed through the canvas proxy");
  const creds = requireCanvasAuth(ctx);

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (req.method === "POST" && !/^application\/json\b/i.test(headers.get("content-type") ?? "")) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  headers.set("authorization", `Bearer ${creds.apiKey}`);

  let upstream: Response;
  try {
    upstream = await fetch(creds.origin + upstreamPath + search, {
      method: req.method, headers,
      // Stream the request body; chat prompts are small but never buffered needlessly.
      body: req.method === "POST" ? req.body : undefined,
      redirect: "manual",
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
    });
  } catch (err) {
    const timedOut = (err as Error)?.name === "TimeoutError";
    const message = timedOut ? "Model Studio did not answer in time" : `Cannot reach Model Studio (${new URL(creds.origin).host})`;
    return json({ error: message, code: "ProxyError", message }, timedOut ? 504 : 502);
  }

  // workerd has no redirect:"error"; refuse upstream redirects instead of forwarding them.
  if (upstream.status >= 300 && upstream.status < 400) {
    try { await upstream.body?.cancel(); } catch { /* already closed */ }
    const message = "Model Studio answered with a redirect; the canvas proxy does not follow redirects";
    return json({ error: message, code: "ProxyError", message }, 502);
  }

  const outHeaders: Record<string, string> = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  const type = upstream.headers.get("content-type");
  if (type) outHeaders["content-type"] = type;
  const scrubbed = upstream.body ? upstream.body.pipeThrough(secretScrubber(creds.apiKey)) : null;
  return new Response(scrubbed, { status: upstream.status, headers: outHeaders });
}
