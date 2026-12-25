/**
 * Reads and replaces the content of an active share link of either kind. Token, creation time and
 * expiry are never written here. Revoked, expired and unknown links all come back as null.
 */
import { all, first, run, nowIso } from "../lib/d1.ts";
import { resolveShareContent, shareRunIds, type LiveProject, type ShareContent, type ShareTaskSelection } from "../lib/share-selection.ts";
import type { AnyShareSnapshot } from "../lib/task-share-snapshot.ts";
import type { WorkerContext } from "../context.ts";

export interface EditableShare {
  table: "task_shares" | "project_shares"; id: string; projectId: string;
  /** The task a single-task link was created for; null for project links. */
  ownTaskId: string | null;
  createdAt: string; expiresAt: string;
  snapshot: AnyShareSnapshot; selection: ShareTaskSelection[] | null;
}

interface EditableRow { id: string; project_id: string; own_task_id: string | null; created_at: string; expires_at: string; snapshot: string; selection: string | null }

/** Run ids per query: D1 allows 100 bound parameters, one is the project id. */
const RUN_ID_CHUNK = 90;

/** Column value of a link's selection. */
export const serializeShareSelection = (tasks: ShareTaskSelection[]): string =>
  JSON.stringify({ tasks: tasks.map(({ taskId, fields, results }) => ({ taskId, fields, results })) });

export async function findEditableShare(ctx: WorkerContext, id: string): Promise<EditableShare | null> {
  const now = nowIso();
  const toShare = (table: EditableShare["table"], row: EditableRow): EditableShare => ({
    table, id: row.id, projectId: row.project_id, ownTaskId: row.own_task_id, createdAt: row.created_at, expiresAt: row.expires_at,
    snapshot: JSON.parse(row.snapshot) as AnyShareSnapshot,
    selection: row.selection === null ? null : (JSON.parse(row.selection) as { tasks: ShareTaskSelection[] }).tasks,
  });
  const taskRow = await first<EditableRow>(ctx.db,
    `SELECT s.id, t.project_id, s.task_id AS own_task_id, s.created_at, s.expires_at, s.snapshot, s.selection
     FROM task_shares s JOIN tasks t ON t.id = s.task_id WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > ?`, id, now);
  if (taskRow) return toShare("task_shares", taskRow);
  const projectRow = await first<EditableRow>(ctx.db,
    `SELECT id, project_id, NULL AS own_task_id, created_at, expires_at, snapshot, selection
     FROM project_shares WHERE id = ? AND revoked_at IS NULL AND expires_at > ?`, id, now);
  return projectRow ? toShare("project_shares", projectRow) : null;
}

/** The link's selection as it can be edited now: one query for tasks, one per 90 run ids. */
export async function loadShareContent(ctx: WorkerContext, share: EditableShare): Promise<ShareContent> {
  const tasks = await all<{ id: string; name: string; kind: string }>(ctx.db, "SELECT id, name, kind FROM tasks WHERE project_id = ?", share.projectId);
  const live: LiveProject = { tasks: new Map(tasks.map(({ id, name, kind }) => [id, { name, kind }])), runs: new Map() };
  const runIds = shareRunIds(share.snapshot, share.selection);
  for (let i = 0; i < runIds.length; i += RUN_ID_CHUNK) {
    const chunk = runIds.slice(i, i + RUN_ID_CHUNK);
    const rows = await all<{ run_id: string; model_key: string; task_id: string }>(ctx.db,
      `SELECT rr.run_id, rr.model_key, r.task_id FROM run_results rr JOIN runs r ON r.id = rr.run_id JOIN tasks t ON t.id = r.task_id
       WHERE t.project_id = ? AND rr.run_id IN (${chunk.map(() => "?").join(",")})`, share.projectId, ...chunk);
    for (const row of rows) {
      const entry = live.runs.get(row.run_id) ?? { taskId: row.task_id, modelKeys: new Set<string>() };
      entry.modelKeys.add(row.model_key);
      live.runs.set(row.run_id, entry);
    }
  }
  return resolveShareContent(share.snapshot, share.selection, share.ownTaskId, live);
}

/** Swaps snapshot and selection together. False when the link was revoked or expired meanwhile. */
export async function replaceShareContent(ctx: WorkerContext, share: EditableShare, snapshot: AnyShareSnapshot, selection: ShareTaskSelection[]): Promise<boolean> {
  const res = await run(ctx.db,
    `UPDATE ${share.table} SET snapshot = ?, selection = ? WHERE id = ? AND revoked_at IS NULL AND expires_at > ?`,
    JSON.stringify(snapshot), serializeShareSelection(selection), share.id, nowIso());
  return (res.meta.changes ?? 0) > 0;
}
