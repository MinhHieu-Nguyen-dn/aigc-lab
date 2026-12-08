/** API-key masking and origin comparison (pure; shared by the Bun server and the Worker). */
/** `sk-abcdef123456789f3a...` -> `sk-****9f3a`; short keys only reveal their last 4 chars (or nothing). */
export function maskKey(key: string): string {
  if (!key) return "";
  if (key.length < 10) return "****";
  if (key.length < 20) return `****${key.slice(-4)}`;
  return `${key.slice(0, 3)}****${key.slice(-4)}`;
}

/** True when both endpoints are valid URLs with the same scheme + host + port. */
export function sameOrigin(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

