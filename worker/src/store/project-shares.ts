/**
 * Project share links in D1: same token scheme, lifetime rules and "active" rule as task links
 * (store/task-shares.ts), but one row covers several tasks of a project. Expired, revoked and
 * unknown links are indistinguishable to callers (all come back as null or 404).
 */
import type { ProjectShareSnapshot } from "../lib/task-share-snapshot.ts";
import { all, first, run, newId, nowIso } from "../lib/d1.ts";
import { generateShareToken, hashShareToken, isShareTokenFormat } from "../lib/share-token.ts";
import type { WorkerContext } from "../context.ts";
import { expiryAfter } from "../lib/share-expiry.ts";
import type { ShareTaskSelection } from "../lib/share-selection.ts";
import { serializeShareSelection } from "./share-content.ts";
import type { CreatedShare } from "./task-shares.ts";

interface ProjectShareRow {
  id: string; token_hash: string; project_id: string; snapshot: string; created_at: string; expires_at: string; revoked_at: string | null;
}

export interface ProjectShareSummary {
  id: string; createdAt: string; expiresAt: string; taskCount: number; resultCount: number; taskNames: string[];
}
export interface ActiveProjectShare { id: string; snapshot: ProjectShareSnapshot; expiresAt: string }

export async function insertProjectShare(ctx: WorkerContext, projectId: string, snapshot: ProjectShareSnapshot, selection: ShareTaskSelection[], hours: number): Promise<CreatedShare> {
  const id = newId("psh");
  const token = generateShareToken();
  const createdAt = nowIso();
  const expiresAt = expiryAfter(createdAt, hours);
  await run(ctx.db,
    "INSERT INTO project_shares (id, token_hash, project_id, snapshot, selection, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id, await hashShareToken(token), projectId, JSON.stringify(snapshot), serializeShareSelection(selection), createdAt, expiresAt);
  return { id, token, createdAt, expiresAt };
}

/** Active links of a project, newest first. Tokens are never readable after creation. */
export async function listActiveProjectShares(ctx: WorkerContext, projectId: string): Promise<ProjectShareSummary[]> {
  const rows = await all<ProjectShareRow>(ctx.db,
    "SELECT * FROM project_shares WHERE project_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC, rowid DESC",
    projectId, nowIso());
  return rows.map((r) => {
    const snapshot = JSON.parse(r.snapshot) as ProjectShareSnapshot;
    return {
      id: r.id, createdAt: r.created_at, expiresAt: r.expires_at, taskCount: snapshot.tasks.length,
      resultCount: snapshot.tasks.reduce((sum, t) => sum + t.groups.reduce((s, g) => s + g.results.length, 0), 0),
      taskNames: snapshot.tasks.map((t) => t.taskName),
    };
  });
}

/** Idempotent like task links. False when no project link has this id. */
export async function revokeProjectShare(ctx: WorkerContext, id: string): Promise<boolean> {
  const row = await first<{ id: string }>(ctx.db, "SELECT id FROM project_shares WHERE id = ?", id);
  if (!row) return false;
  await run(ctx.db, "UPDATE project_shares SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?", nowIso(), id);
  return true;
}

/** Looks a raw token up by its hash; null for malformed, unknown, revoked or expired links. */
export async function findActiveProjectShare(ctx: WorkerContext, token: string): Promise<ActiveProjectShare | null> {
  if (!isShareTokenFormat(token)) return null;
  const row = await first<ProjectShareRow>(ctx.db,
    "SELECT * FROM project_shares WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?",
    await hashShareToken(token), nowIso());
  if (!row) return null;
  return { id: row.id, snapshot: JSON.parse(row.snapshot) as ProjectShareSnapshot, expiresAt: row.expires_at };
}

