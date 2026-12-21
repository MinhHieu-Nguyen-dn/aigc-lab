/**
 * Authenticated share-link management: create a frozen snapshot link for a task, list the
 * task's active links (never their tokens), and revoke one. The raw token is returned once,
 * in the create response.
 */
import { HttpError, isRecord, json, readJsonBody } from "../lib/http.ts";
import { all } from "../lib/d1.ts";
import type { Router } from "../../../src/server/router.ts";
import type { ModelResult, RunInputs } from "../../../src/server/run-store.ts";
import type { WorkerContext } from "../context.ts";
import { getTask } from "../store/projects.ts";
import { insertShare, listActiveShares, revokeShare } from "../store/task-shares.ts";
import { SHARE_FIELD_KEYS, buildShareSnapshot, type SelectedRun, type ShareFields } from "../lib/task-share-snapshot.ts";

/** Bounds the D1 IN-list (100 bound parameters per query) and the snapshot size. */
export const MAX_SHARED_RESULTS = 50;

interface Selection { fields: ShareFields; results: { runId: string; modelKey: string }[] }

export function parseShareSelection(body: Record<string, unknown>): Selection {
  if (body.fields !== undefined && !isRecord(body.fields)) throw new HttpError(400, "'fields' must be an object");
  const rawFields = (body.fields ?? {}) as Record<string, unknown>;
  const fields = Object.fromEntries(SHARE_FIELD_KEYS.map((k) => [k, rawFields[k] === true])) as ShareFields;

  if (body.results !== undefined && !Array.isArray(body.results)) throw new HttpError(400, "'results' must be an array");
  const seen = new Set<string>();
  const results: Selection["results"] = [];
  for (const item of (body.results ?? []) as unknown[]) {
    if (!isRecord(item) || typeof item.runId !== "string" || !item.runId || typeof item.modelKey !== "string" || !item.modelKey) {
      throw new HttpError(400, "Each result needs a non-empty 'runId' and 'modelKey'");
    }
    const key = `${item.runId}\u0000${item.modelKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ runId: item.runId, modelKey: item.modelKey });
  }
  if (results.length > MAX_SHARED_RESULTS) throw new HttpError(400, `At most ${MAX_SHARED_RESULTS} results can be shared in one link`);
  if (!results.length && !SHARE_FIELD_KEYS.some((k) => fields[k])) throw new HttpError(400, "Select at least one field or one result to share");
  return { fields, results };
}

interface ResultRow { run_id: string; model_key: string; data: string; created_at: string; inputs: string }

/** Loads the selected results, rejecting any that do not belong to this task. */
async function loadSelectedRuns(ctx: WorkerContext, taskId: string, selected: Selection["results"]): Promise<SelectedRun[]> {
  if (!selected.length) return [];
  const runIds = [...new Set(selected.map((s) => s.runId))];
  const rows = await all<ResultRow>(ctx.db,
    `SELECT rr.run_id, rr.model_key, rr.data, r.created_at, r.inputs FROM run_results rr JOIN runs r ON r.id = rr.run_id
     WHERE r.task_id = ? AND rr.run_id IN (${runIds.map(() => "?").join(",")}) ORDER BY rr.run_id, rr.idx ASC`,
    taskId, ...runIds);
  const wanted = new Set(selected.map((s) => `${s.runId}\u0000${s.modelKey}`));
  const byRun = new Map<string, SelectedRun>();
  for (const row of rows) {
    const key = `${row.run_id}\u0000${row.model_key}`;
    if (!wanted.has(key)) continue;
    wanted.delete(key);
    let group = byRun.get(row.run_id);
    if (!group) {
      group = { runId: row.run_id, createdAt: row.created_at, inputs: JSON.parse(row.inputs) as RunInputs, results: [] };
      byRun.set(row.run_id, group);
    }
    group.results.push(JSON.parse(row.data) as ModelResult);
  }
  if (wanted.size) throw new HttpError(400, "A selected result does not belong to this task");
  return [...byRun.values()];
}

export function registerTaskShareRoutes(router: Router<WorkerContext>): void {
  router
    .add("POST", "/api/tasks/:tid/shares", async (req, p, ctx) => {
      const selection = parseShareSelection(await readJsonBody(req));
      const task = await getTask(ctx, p.tid!);
      const runs = await loadSelectedRuns(ctx, task.id, selection.results);
      const share = await insertShare(ctx, task.id, buildShareSnapshot(task, selection.fields, runs));
      const url = `${new URL(req.url).origin}/?share=${share.token}`;
      return json({ id: share.id, token: share.token, url, expiresAt: share.expiresAt, createdAt: share.createdAt }, 201);
    })
    .add("GET", "/api/tasks/:tid/shares", async (_req, p, ctx) => {
      await getTask(ctx, p.tid!);
      return json({ shares: await listActiveShares(ctx, p.tid!) });
    })
    .add("DELETE", "/api/shares/:id", async (_req, p, ctx) => {
      await revokeShare(ctx, p.id!);
      return new Response(null, { status: 204 });
    });
}
