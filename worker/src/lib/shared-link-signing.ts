/**
 * Expiring signed links for translation inputs. Aidge downloads the file itself, so the link has
 * to work without the login cookie; the bucket stays private and the Worker only serves an object
 * whose path, expiry and HMAC match. The key is the access password with its own message prefix,
 * so a session token can never be replayed as a link signature (or the reverse), and rotating
 * ACCESS_PASSWORD revokes every outstanding link. Nothing here logs or returns the password.
 */
import { timingSafeEqual } from "../gate-session.ts";

export const SHARED_PREFIX = "/shared/";
export const SHARED_LINK_SECONDS = 72 * 3600;
/** `/shared/<uuid>.<ext>`: the only object names the public route will look up. */
export const SHARED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpe?g|bmp|webp|mp4|mov)$/;

const encoder = new TextEncoder();

async function mac(password: string, name: string, expiresAtMs: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(`aigc-shared.v1.${name}.${expiresAtMs}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Absolute link for `name`, valid for 72 hours (the R2 lifecycle deletes the object after 3 days). */
export async function signSharedLink(origin: string, password: string, name: string, nowMs = Date.now()): Promise<{ url: string; expiresAt: string }> {
  const expiresAtMs = nowMs + SHARED_LINK_SECONDS * 1000;
  const sig = await mac(password, name, expiresAtMs);
  return { url: `${origin}${SHARED_PREFIX}${name}?exp=${expiresAtMs}&sig=${sig}`, expiresAt: new Date(expiresAtMs).toISOString() };
}

/** True only for a well-formed, unexpired link whose signature matches (timing-safe). */
export async function verifySharedLink(password: string, name: string, exp: string | null, sig: string | null, nowMs = Date.now()): Promise<boolean> {
  if (!password || !SHARED_NAME.test(name) || !exp || !sig || !/^\d{10,16}$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const expiresAtMs = Number(exp);
  if (expiresAtMs <= nowMs || expiresAtMs - nowMs > SHARED_LINK_SECONDS * 1000) return false;
  return timingSafeEqual(await mac(password, name, expiresAtMs), sig);
}
