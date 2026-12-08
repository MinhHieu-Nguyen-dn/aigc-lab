/**
 * Model Studio proxy for the ad canvas (`/canvas/proxy/<path>`). The browser never holds a key:
 * the request goes to the origin of the SAVED global Model Studio endpoint with the saved key
 * added here. Only a small allowlist of DashScope paths is forwarded, only a few request headers
 * pass through, and the key is scrubbed from every response body (streamed chat included).
 */
import type { AppContext } from "./app-context.ts";
import { HttpError, json } from "./http-utils.ts";
import { loadAuth, resolveEffective } from "./model-studio-auth-store.ts";

/** Exact paths the canvas calls: chat/models (OpenAI-compatible), generation, tasks, catalog, uploads. */
const ALLOWED_PATHS: RegExp[] = [
  /^\/compatible-mode\/v1\/chat\/completions$/,
  /^\/compatible-mode\/v1\/models$/,
  /^\/api\/v1\/services\/aigc\/multimodal-generation\/generation$/,
  /^\/api\/v1\/services\/aigc\/video-generation\/video-synthesis$/,
  /^\/api\/v1\/tasks\/[A-Za-z0-9_-]+$/,
  /^\/api\/v1\/models$/,
  /^\/api\/v1\/uploads$/,
];
const FORWARDED_REQUEST_HEADERS = ["content-type", "accept", "x-dashscope-async", "x-dashscope-ossresourceresolve"];
const UPSTREAM_TIMEOUT_MS = 10 * 60_000;

export interface CanvasCredentials {
  endpoint: string;
  apiKey: string;
  /** `scheme://host[:port]` of the saved endpoint; every proxied call goes there. */
  origin: string;
}

/** Saved global Model Studio credentials, or null when none (or no key) are stored. */
export function canvasCredentials(ctx: AppContext): CanvasCredentials | null {
  const effective = resolveEffective(loadAuth(ctx.imagesDir), null);
  if (!effective?.apiKey) return null;
  try {
    return { endpoint: effective.endpoint, apiKey: effective.apiKey, origin: new URL(effective.endpoint).origin };
  } catch {
    return null;
  }
}

export function requireCanvasCredentials(ctx: AppContext): CanvasCredentials {
  const creds = canvasCredentials(ctx);
  if (!creds) throw new HttpError(412, "No Model Studio credentials saved. Open Global settings in the main app and save an endpoint and API key.");
  return creds;
}

/** True for an allowlisted upstream path without dot segments or empty segments. */
export function isAllowedProxyPath(path: string): boolean {
  const segments = path.split("/").slice(1);
  if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
  return ALLOWED_PATHS.some((re) => re.test(path));
}

/**
 * Streaming replacement of `secret` by `***`. Holds back only the longest chunk suffix that could
 * start the secret, so streamed chat tokens are not delayed by more than a few bytes.
 */
export function secretScrubber(secret: string): TransformStream<Uint8Array, Uint8Array> {
  const needle = new TextEncoder().encode(secret);
  const mask = new TextEncoder().encode("***");
  let carry = new Uint8Array(0);
  const startsAt = (buf: Uint8Array, at: number, len: number) => {
    for (let k = 0; k < len; k++) if (buf[at + k] !== needle[k]) return false;
    return true;
  };
  return new TransformStream({
    transform(chunk, controller) {
      const buf = new Uint8Array(carry.length + chunk.length);
      buf.set(carry);
      buf.set(chunk, carry.length);
      let from = 0;
      let at = buf.indexOf(needle[0]!, 0);
      while (at !== -1 && at <= buf.length - needle.length) {
        if (startsAt(buf, at, needle.length)) {
          if (at > from) controller.enqueue(buf.slice(from, at));
          controller.enqueue(mask);
          from = at + needle.length;
          at = buf.indexOf(needle[0]!, from);
        } else at = buf.indexOf(needle[0]!, at + 1);
      }
      // Hold back the longest tail that is a prefix of the secret; emit the rest.
      let hold = Math.min(needle.length - 1, buf.length - from);
      while (hold > 0 && !startsAt(buf, buf.length - hold, hold)) hold--;
      if (buf.length - hold > from) controller.enqueue(buf.slice(from, buf.length - hold));
      carry = buf.slice(buf.length - hold);
    },
    flush(controller) {
      if (carry.length) controller.enqueue(carry);
    },
  });
}

/** Forwards one canvas call to Model Studio with the saved key. `upstreamPath` includes the leading slash. */
export async function proxyModelStudio(ctx: AppContext, req: Request, upstreamPath: string, search: string): Promise<Response> {
  if (req.method !== "GET" && req.method !== "POST") throw new HttpError(405, "Method not allowed");
  if (!isAllowedProxyPath(upstreamPath)) throw new HttpError(403, "This Model Studio path is not allowed through the canvas proxy");
  const creds = requireCanvasCredentials(ctx);

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (req.method === "POST" && !/^application\/json\b/i.test(headers.get("content-type") ?? "")) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  headers.set("authorization", `Bearer ${creds.apiKey}`);
  const body = req.method === "POST" ? await req.arrayBuffer() : undefined;

  let upstream: Response;
  try {
    upstream = await fetch(creds.origin + upstreamPath + search, {
      method: req.method, headers, body, redirect: "error",
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
    });
  } catch (err) {
    const timedOut = (err as Error)?.name === "TimeoutError";
    const message = timedOut ? "Model Studio did not answer in time" : `Cannot reach Model Studio (${new URL(creds.origin).host})`;
    return json({ error: message, code: "ProxyError", message }, timedOut ? 504 : 502);
  }

  const outHeaders: Record<string, string> = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  const type = upstream.headers.get("content-type");
  if (type) outHeaders["content-type"] = type;
  const scrubbed = upstream.body ? upstream.body.pipeThrough(secretScrubber(creds.apiKey)) : null;
  return new Response(scrubbed, { status: upstream.status, headers: outHeaders });
}
