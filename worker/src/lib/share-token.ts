/**
 * Bearer tokens for task share links: 32 random bytes as unpadded base64url (43 chars). Only the
 * hex SHA-256 of a token is stored, so a leaked database cannot be turned back into live links.
 */
const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const toHex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateShareToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));
}

/** Strict shape check before any hashing or lookup; anything else is treated as unknown. */
export const isShareTokenFormat = (token: string): boolean => TOKEN_PATTERN.test(token);

export async function hashShareToken(token: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
}
