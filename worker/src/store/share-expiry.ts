/**
 * Changes the expiry of an active share link of either kind (ids are unique across the task and
 * project tables). Revoked, expired and unknown links all come back as null, like every other
 * share lookup, so a caller cannot revive a dead link by editing it.
 */
import { HttpError } from "../lib/http.ts";
import { first, run, nowIso } from "../lib/d1.ts";
import { expiryAfter } from "../lib/share-expiry.ts";
import type { WorkerContext } from "../context.ts";

const SHARE_TABLES = ["task_shares", "project_shares"] as const;

export interface ShareExpiry { id: string; createdAt: string; expiresAt: string }

/** Sets the link's lifetime to `hours` after its creation; 400 when that time has already passed. */
export async function updateShareExpiry(ctx: WorkerContext, id: string, hours: number): Promise<ShareExpiry | null> {
  const now = nowIso();
  for (const table of SHARE_TABLES) {
    const row = await first<{ created_at: string }>(ctx.db,
      `SELECT created_at FROM ${table} WHERE id = ? AND revoked_at IS NULL AND expires_at > ?`, id, now);
    if (!row) continue;
    const expiresAt = expiryAfter(row.created_at, hours);
    if (expiresAt <= now) throw new HttpError(400, `This link is already older than ${hours} hours; choose a longer lifetime`);
    // Re-check "active" in the write so a revoke that lands in between is not undone.
    const res = await run(ctx.db,
      `UPDATE ${table} SET expires_at = ? WHERE id = ? AND revoked_at IS NULL AND expires_at > ?`, expiresAt, id, now);
    if (!res.meta.changes) return null;
    return { id, createdAt: row.created_at, expiresAt };
  }
  return null;
}
