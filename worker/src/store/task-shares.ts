/**
 * Task share links in D1. A share row holds a frozen snapshot plus the SHA-256 of its bearer
 * token; it is "active" only while not revoked and before expires_at. Expired, revoked and
 * unknown links are indistinguishable to callers (all come back as null).
 */
import { SHARE_FIELD_KEYS, type AnyShareSnapshot, type ShareFields, type ShareSnapshot } from "../lib/task-share-snapshot.ts";
import { snapshotSections, type ShareTaskSelection } from "../lib/share-selection.ts";
import { all, first, run, newId, nowIso } from "../lib/d1.ts";
import { generateShareToken, hashShareToken, isShareTokenFormat } from "../lib/share-token.ts";
import type { WorkerContext } from "../context.ts";
import { expiryAfter } from "../lib/share-expiry.ts";
import { serializeShareSelection } from "./share-content.ts";

interface ShareRow {
  id: string; token_hash: string; task_id: string; snapshot: string; created_at: string; expires_at: string; revoked_at: string | null;
}

export interface CreatedShare { id: string; token: string; createdAt: string; expiresAt: string }
/** An edited task link can cover several tasks; `fields` then lists what is shared for at least one of them. */
export interface ShareSummary { id: string; createdAt: string; expiresAt: string; fields: ShareFields; resultCount: number; taskCount: number; taskNames: string[] }
export interface ActiveShare { id: string; snapshot: AnyShareSnapshot; expiresAt: string }

/** `hours` is the link lifetime, already validated by parseShareHours. */
export async function insertShare(ctx: WorkerContext, snapshot: ShareSnapshot, selection: ShareTaskSelection, hours: number): Promise<CreatedShare> {
  const id = newId("sh");
  const token = generateShareToken();
  const createdAt = nowIso();
  const expiresAt = expiryAfter(createdAt, hours);
  await run(ctx.db,
    "INSERT INTO task_shares (id, token_hash, task_id, snapshot, selection, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id, await hashShareToken(token), selection.taskId, JSON.stringify(snapshot), serializeShareSelection([selection]), createdAt, expiresAt);
  return { id, token, createdAt, expiresAt };
}

/** Active links of a task, newest first. Tokens are never readable after creation. */
export async function listActiveShares(ctx: WorkerContext, taskId: string): Promise<ShareSummary[]> {
  const rows = await all<ShareRow>(ctx.db,
    "SELECT * FROM task_shares WHERE task_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC, rowid DESC",
    taskId, nowIso());
  return rows.map((r) => {
    const sections = snapshotSections(JSON.parse(r.snapshot) as AnyShareSnapshot);
    return {
      id: r.id, createdAt: r.created_at, expiresAt: r.expires_at,
      fields: Object.fromEntries(SHARE_FIELD_KEYS.map((k) => [k, sections.some((s) => s.fields[k])])) as ShareFields,
      resultCount: sections.reduce((sum, s) => sum + s.groups.reduce((n, g) => n + g.results.length, 0), 0),
      taskCount: sections.length, taskNames: sections.map((s) => s.taskName),
    };
  });
}

/** Idempotent: revoking an already revoked link keeps the first revocation time. False when no task link has this id. */
export async function revokeShare(ctx: WorkerContext, id: string): Promise<boolean> {
  const row = await first<{ id: string }>(ctx.db, "SELECT id FROM task_shares WHERE id = ?", id);
  if (!row) return false;
  await run(ctx.db, "UPDATE task_shares SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?", nowIso(), id);
  return true;
}

/** Looks a raw token up by its hash; null for malformed, unknown, revoked or expired links. */
export async function findActiveShare(ctx: WorkerContext, token: string): Promise<ActiveShare | null> {
  if (!isShareTokenFormat(token)) return null;
  const row = await first<ShareRow>(ctx.db,
    "SELECT * FROM task_shares WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?",
    await hashShareToken(token), nowIso());
  if (!row) return null;
  return { id: row.id, snapshot: JSON.parse(row.snapshot) as AnyShareSnapshot, expiresAt: row.expires_at };
}
