/**
 * Pure core of the ad canvas Model Studio proxy: the path allowlist, forwarded header list and
 * the streaming secret scrubber. Shared by the Bun proxy and the Cloudflare Worker proxy;
 * no Bun, node or filesystem dependencies.
 */
/** Exact paths the canvas calls: chat/models (OpenAI-compatible), generation, tasks, catalog, uploads. */
export const ALLOWED_PATHS: RegExp[] = [
  /^\/compatible-mode\/v1\/chat\/completions$/,
  /^\/compatible-mode\/v1\/models$/,
  /^\/api\/v1\/services\/aigc\/multimodal-generation\/generation$/,
  /^\/api\/v1\/services\/aigc\/video-generation\/video-synthesis$/,
  /^\/api\/v1\/tasks\/[A-Za-z0-9_-]+$/,
  /^\/api\/v1\/models$/,
  /^\/api\/v1\/uploads$/,
];
export const FORWARDED_REQUEST_HEADERS = ["content-type", "accept", "x-dashscope-async", "x-dashscope-ossresourceresolve"];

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

