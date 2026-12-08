/**
 * Gate session tokens: HMAC-SHA256 keyed by the access password over the issued-at timestamp.
 * The age is verified server-side (7 days), so a captured cookie stops working on its own and
 * rotating ACCESS_PASSWORD revokes every session. Comparison is timing-safe; the password
 * itself is never stored, logged or returned.
 */

export const COOKIE = "aigc_auth";
export const SESSION_MAX_AGE_S = 7 * 24 * 3600;

const encoder = new TextEncoder();

const toHex = (buf: ArrayBuffer): string =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Constant-work password check (both sides hashed to equal length before comparing). */
export async function passwordMatches(given: string, expected: string): Promise<boolean> {
  return timingSafeEqual(await sha256Hex(given), await sha256Hex(expected));
}

async function sessionMac(password: string, issuedAt: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(`aigc-auth.v1.${issuedAt}`)));
}

export async function mintSessionToken(password: string): Promise<string> {
  const issuedAt = Date.now();
  return `${issuedAt}.${await sessionMac(password, issuedAt)}`;
}

/** Valid only when the MAC matches and the token is between 0 and 7 days old. */
export async function verifySessionToken(password: string, token: string | null): Promise<boolean> {
  if (!token) return false;
  const m = /^(\d{10,16})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return false;
  const issuedAt = Number(m[1]);
  const age = Date.now() - issuedAt;
  if (age < 0 || age > SESSION_MAX_AGE_S * 1000) return false;
  return timingSafeEqual(await sessionMac(password, issuedAt), m[2]!);
}

export function getCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie") || "";
  const match = header.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"));
  return match ? match[1]! : null;
}
