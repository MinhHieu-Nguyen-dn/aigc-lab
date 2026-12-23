/**
 * Authenticated project share-link management: one frozen link covering several tasks of a
 * project, each task with its own field selection and chosen results. Lists active links
 * (never their tokens); revoking goes through DELETE /api/shares/:id like task links.
 */
import { HttpError, isRecord, json, readJsonBody } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import type { WorkerContext } from "../context.ts";
import { getProject, getProjectTasksByIds } from "../store/projects.ts";
import { insertProjectShare, listActiveProjectShares } from "../store/project-shares.ts";
import { AssetTable, buildTaskSection, type ProjectShareSnapshot } from "../lib/task-share-snapshot.ts";
import { parseShareHours } from "../lib/share-expiry.ts";
import { loadSelectedRunsByTask, parseShareSelection, type Selection } from "./task-shares.ts";

/** Per-link limits: tasks per link and results across all tasks (each task keeps its own 50). */
export const MAX_SHARED_TASKS = 20;
export const MAX_PROJECT_SHARED_RESULTS = 200;
/** Stored snapshot cap in UTF-8 bytes, kept below D1's 2 MB limit for one value so a huge link fails as a 400. */
export const MAX_SNAPSHOT_BYTES = 1_500_000;

export interface ProjectSelection { tasks: (Selection & { taskId: string })[] }

/** Validates the body; each task entry follows the task-link rules (fields and/or results). */
export function parseProjectShareSelection(body: Record<string, unknown>): ProjectSelection {
  if (!Array.isArray(body.tasks) || !body.tasks.length) throw new HttpError(400, "Select at least one task to share");
  if (body.tasks.length > MAX_SHARED_TASKS) throw new HttpError(400, `At most ${MAX_SHARED_TASKS} tasks can be shared in one link`);
  const seen = new Set<string>();
  const seenResults = new Set<string>(); // a result belongs to one task, so it may appear once per link
  const tasks: ProjectSelection["tasks"] = [];
  let total = 0;
  for (const item of body.tasks as unknown[]) {
    if (!isRecord(item) || typeof item.taskId !== "string" || !item.taskId) throw new HttpError(400, "Each task needs a non-empty 'taskId'");
    if (seen.has(item.taskId)) throw new HttpError(400, "A task appears more than once");
    seen.add(item.taskId);
    const selection = parseShareSelection(item);
    for (const r of selection.results) {
      const key = `${r.runId}\u0000${r.modelKey}`;
      if (seenResults.has(key)) throw new HttpError(400, "A result is selected under more than one task");
      seenResults.add(key);
    }
    total += selection.results.length;
    tasks.push({ taskId: item.taskId, ...selection });
  }
  if (total > MAX_PROJECT_SHARED_RESULTS) throw new HttpError(400, `At most ${MAX_PROJECT_SHARED_RESULTS} results can be shared in one link`);
  return { tasks };
}

export function registerProjectShareRoutes(router: Router<WorkerContext>): void {
  router
    .add("POST", "/api/projects/:pid/shares", async (req, p, ctx) => {
      const body = await readJsonBody(req);
      const selection = parseProjectShareSelection(body);
      const hours = parseShareHours(body.hours);
      const project = await getProject(ctx, p.pid!);
      // Fixed query count whatever the task count: the Free plan allows 50 D1 queries per request.
      const loaded = await getProjectTasksByIds(ctx, project.id, selection.tasks.map((t) => t.taskId));
      const runsByTask = await loadSelectedRunsByTask(ctx, selection.tasks);
      const assets = new AssetTable();
      const tasks: ProjectShareSnapshot["tasks"] = selection.tasks.map((entry, i) =>
        buildTaskSection(loaded[i]!, entry.fields, runsByTask.get(entry.taskId)!, assets));
      const snapshot: ProjectShareSnapshot = { v: 2, projectName: project.name, assets: assets.paths, tasks };
      if (new TextEncoder().encode(JSON.stringify(snapshot)).byteLength > MAX_SNAPSHOT_BYTES) {
        throw new HttpError(400, "This link would be too large; share fewer results or untick long fields");
      }
      const share = await insertProjectShare(ctx, project.id, snapshot, hours);
      const url = `${new URL(req.url).origin}/?share=${share.token}`;
      return json({ id: share.id, token: share.token, url, expiresAt: share.expiresAt, createdAt: share.createdAt }, 201);
    })
    .add("GET", "/api/projects/:pid/shares", async (_req, p, ctx) => {
      await getProject(ctx, p.pid!);
      return json({ shares: await listActiveProjectShares(ctx, p.pid!) });
    });
}
