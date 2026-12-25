/**
 * Authenticated project share-link management: one frozen link covering several tasks of a
 * project, each task with its own field selection and chosen results. Lists active links
 * (never their tokens); revoking goes through DELETE /api/shares/:id like task links.
 * Also reads and replaces the content of an active link of either kind (/api/shares/:id/content).
 */
import { HttpError, isRecord, json, readJsonBody } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import type { ProjectJson } from "../../../src/server/project-task-store.ts";
import type { WorkerContext } from "../context.ts";
import { getProject, getProjectTasksByIds, getTask } from "../store/projects.ts";
import { insertProjectShare, listActiveProjectShares } from "../store/project-shares.ts";
import { findEditableShare, loadShareContent, replaceShareContent, type EditableShare } from "../store/share-content.ts";
import { AssetTable, buildShareSnapshot, buildTaskSection, type AnyShareSnapshot, type ProjectShareSnapshot } from "../lib/task-share-snapshot.ts";
import { parseShareHours } from "../lib/share-expiry.ts";
import { loadSelectedRuns, loadSelectedRunsByTask, parseShareSelection, type Selection } from "./task-shares.ts";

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

function assertSnapshotSize(snapshot: AnyShareSnapshot): void {
  if (new TextEncoder().encode(JSON.stringify(snapshot)).byteLength > MAX_SNAPSHOT_BYTES) {
    throw new HttpError(400, "This link would be too large; share fewer results or untick long fields");
  }
}

/** Freezes the selected tasks from their current data; 400 when a task is not in the project. */
async function snapshotProject(ctx: WorkerContext, project: ProjectJson, selection: ProjectSelection): Promise<ProjectShareSnapshot> {
  // Fixed query count whatever the task count: the Free plan allows 50 D1 queries per request.
  const loaded = await getProjectTasksByIds(ctx, project.id, selection.tasks.map((t) => t.taskId));
  const runsByTask = await loadSelectedRunsByTask(ctx, selection.tasks);
  const assets = new AssetTable();
  const tasks = selection.tasks.map((entry, i) => buildTaskSection(loaded[i]!, entry.fields, runsByTask.get(entry.taskId)!, assets));
  return { v: 2, projectName: project.name, assets: assets.paths, tasks };
}

/** New snapshot of an edited link: a task link covering just its own task stays a plain task link. */
async function snapshotEdited(ctx: WorkerContext, share: EditableShare, selection: ProjectSelection): Promise<AnyShareSnapshot> {
  const [only] = selection.tasks;
  if (selection.tasks.length === 1 && only!.taskId === share.ownTaskId) {
    return buildShareSnapshot(await getTask(ctx, only!.taskId), only!.fields, await loadSelectedRuns(ctx, only!.taskId, only!.results));
  }
  return snapshotProject(ctx, await getProject(ctx, share.projectId), selection);
}

export function registerProjectShareRoutes(router: Router<WorkerContext>): void {
  router
    .add("POST", "/api/projects/:pid/shares", async (req, p, ctx) => {
      const body = await readJsonBody(req);
      const selection = parseProjectShareSelection(body);
      const hours = parseShareHours(body.hours);
      const project = await getProject(ctx, p.pid!);
      const snapshot = await snapshotProject(ctx, project, selection);
      assertSnapshotSize(snapshot);
      const share = await insertProjectShare(ctx, project.id, snapshot, selection.tasks, hours);
      const url = `${new URL(req.url).origin}/?share=${share.token}`;
      return json({ id: share.id, token: share.token, url, expiresAt: share.expiresAt, createdAt: share.createdAt }, 201);
    })
    .add("GET", "/api/projects/:pid/shares", async (_req, p, ctx) => {
      await getProject(ctx, p.pid!);
      return json({ shares: await listActiveProjectShares(ctx, p.pid!) });
    })
    .add("GET", "/api/shares/:id/content", async (_req, p, ctx) => {
      const share = await findEditableShare(ctx, p.id!);
      if (!share) throw new HttpError(404, "Share not found");
      return json({ projectId: share.projectId, ...(await loadShareContent(ctx, share)) });
    })
    .add("PUT", "/api/shares/:id/content", async (req, p, ctx) => {
      // Body like the project-link create call. Token and expiry stay as they are.
      const selection = parseProjectShareSelection(await readJsonBody(req));
      const share = await findEditableShare(ctx, p.id!);
      if (!share) throw new HttpError(404, "Share not found");
      const snapshot = await snapshotEdited(ctx, share, selection);
      assertSnapshotSize(snapshot);
      if (!(await replaceShareContent(ctx, share, snapshot, selection.tasks))) throw new HttpError(404, "Share not found");
      return json({ id: share.id, createdAt: share.createdAt, expiresAt: share.expiresAt });
    });
}
