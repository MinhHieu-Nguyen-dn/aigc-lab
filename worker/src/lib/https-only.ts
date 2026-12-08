/**
 * HTTPS only. A plain-HTTP request is redirected before the password gate reads it, so the
 * login form is never served over HTTP; HTTPS responses tell the browser to stay on HTTPS.
 * Done in the Worker so it covers just this app, not every hostname on the zone.
 */

// `wrangler dev` has no TLS by default.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** 308 keeps the method and body. Returns null when the request may be served as it is. */
export function httpsRedirect(url: URL): Response | null {
  if (url.protocol !== "http:" || LOOPBACK_HOSTS.has(url.hostname)) return null;
  const target = new URL(url);
  target.protocol = "https:";
  target.port = ""; // Cloudflare also takes HTTP on 8080 etc., which do not speak TLS
  return new Response(null, { status: 308, headers: { location: target.href } });
}
