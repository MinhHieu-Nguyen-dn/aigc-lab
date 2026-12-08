/** Id and timestamp helpers (pure; shared by the Bun server and the Cloudflare Worker). */
/** Short url-safe id with a type prefix, e.g. `p_1a2b3c4d5e6f`. */
export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
