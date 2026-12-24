/**
 * Lifetime of share links (task and project): chosen in whole hours at creation, 1–168 h,
 * 72 h when not given. An edit sets the total lifetime counted from creation, so a link can
 * never live past 168 h after it was made. Media behind a link is kept by the R2 lifecycle
 * on `assets/` for MEDIA_RETENTION_DAYS after each file was written, which covers the
 * longest link for media made just before sharing.
 */
import { HttpError } from "./http.ts";

export const DEFAULT_SHARE_HOURS = 72;
export const MIN_SHARE_HOURS = 1;
export const MAX_SHARE_HOURS = 168;
export const MEDIA_RETENTION_DAYS = 8;

/** Reads `hours` from a request body: absent means the default; anything else must be a whole number in range. */
export function parseShareHours(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_SHARE_HOURS;
  if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_SHARE_HOURS || value > MAX_SHARE_HOURS) {
    throw new HttpError(400, `'hours' must be a whole number from ${MIN_SHARE_HOURS} to ${MAX_SHARE_HOURS}`);
  }
  return value;
}

/** ISO time `hours` after `createdAt`. */
export function expiryAfter(createdAt: string, hours: number): string {
  return new Date(Date.parse(createdAt) + hours * 3600_000).toISOString();
}
