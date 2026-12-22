/**
 * Projects and tasks in D1 (async port of src/server/project-task-store.ts). JSON shapes,
 * validation and cascade behaviour match the Bun server; file cleanup goes through R2.
 */
import type { ProjectJson, TaskJson } from "../../../src/server/project-task-store.ts";
import { parseStoredVideoParams, mergeVideoParams } from "../../../src/server/video-params-validation.ts";
import { validateModelKeys, validateN, validateSeed, validateSize } from "../../../src/server/generation-params-validation.ts";
import type { TaskKind } from "../../../src/server/ref-media-validation.ts";
import { HttpError } from "../lib/http.ts";
import { all, first, run, newId, nowIso } from "../lib/d1.ts";
import { deletePrefix, assetKey } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";
import { getCatalog, getVideoCatalog } from "./catalog.ts";
import { listRefs, listRefsForTasks } from "./refs.ts";
import type { RefJson } from "../../../src/server/ref-store.ts";

interface ProjectRow { id: string; name: string; created_at: string; updated_at: string }
interface TaskRow {
  id: string; project_id: string; name: string; prompt: string; negative_prompt: string; size: string;
  n: number; seed: number | null; prompt_extend: number; models: string; created_at: string; updated_at: string;
  kind: string; video_params: string;
}

const toProject = (r: ProjectRow): ProjectJson => ({ id: r.id, name: r.name, createdAt: r.created_at, updatedAt: r.updated_at });

export async function listProjects(ctx: WorkerContext): Promise<ProjectJson[]> {
  return (await all<ProjectRow>(ctx.db, "SELECT * FROM projects ORDER BY created_at ASC")).map(toProject);
}

export async function getProject(ctx: WorkerContext, pid: string): Promise<ProjectJson> {
  const row = await first<ProjectRow>(ctx.db, "SELECT * FROM projects WHERE id = ?", pid);
  if (!row) throw new HttpError(404, "Project not found");
  return toProject(row);
}

export async function createProject(ctx: WorkerContext, name: string): Promise<ProjectJson> {
  const id = newId("p");
  const now = nowIso();
  await run(ctx.db, "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", id, name, now, now);
  return getProject(ctx, id);
}

export async function renameProject(ctx: WorkerContext, id: string, name: string): Promise<ProjectJson> {
  await getProject(ctx, id);
  await run(ctx.db, "UPDATE projects SET name = ?, updated_at = ? WHERE id = ?", name, nowIso(), id);
  return getProject(ctx, id);
}

/** Deletes the project rows (cascade) and every stored file under its prefix. */
export async function deleteProject(ctx: WorkerContext, id: string): Promise<void> {
  await getProject(ctx, id);
  await run(ctx.db, "DELETE FROM projects WHERE id = ?", id);
  await deletePrefix(ctx.media, assetKey(`projects/${id}/`));
}

async function toTask(ctx: WorkerContext, r: TaskRow, knownKeys?: Record<TaskKind, Set<string>>, refs?: RefJson[]): Promise<TaskJson> {
  const kind: TaskKind = r.kind === "video" ? "video" : "image";
  let models: string[] = [];
  try {
    const parsed: unknown = JSON.parse(r.models);
    if (Array.isArray(parsed)) models = parsed.filter((m): m is string => typeof m === "string");
  } catch {
    models = [];
  }
  // A model removed from the registry drops out of the selection instead of failing the next compile.
  const known = knownKeys?.[kind] ?? new Set(await catalogKeysFor(ctx, kind));
  models = models.filter((m) => known.has(m));
  return {
    id: r.id, projectId: r.project_id, name: r.name, kind,
    videoParams: parseStoredVideoParams(r.video_params), prompt: r.prompt, negativePrompt: r.negative_prompt,
    size: r.size, n: r.n, seed: r.seed, promptExtend: !!r.prompt_extend, models,
    refs: refs ?? await listRefs(ctx, r.id), createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export async function listTasks(ctx: WorkerContext, projectId: string): Promise<TaskJson[]> {
  await getProject(ctx, projectId);
  const rows = await all<TaskRow>(ctx.db, "SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at ASC", projectId);
  // Read each catalog once for the whole list; D1 caps the queries of one invocation.
  const knownKeys = { image: new Set(await catalogKeysFor(ctx, "image")), video: new Set(await catalogKeysFor(ctx, "video")) };
  return Promise.all(rows.map((r) => toTask(ctx, r, knownKeys)));
}

/**
 * Several tasks of one project in a fixed number of queries (task rows, refs, catalogs), in the
 * order of `ids`. Throws 400 when an id is not a task of this project. Keep `ids` under 100.
 */
export async function getProjectTasksByIds(ctx: WorkerContext, projectId: string, ids: string[]): Promise<TaskJson[]> {
  if (!ids.length) return [];
  const rows = await all<TaskRow>(ctx.db, `SELECT * FROM tasks WHERE project_id = ? AND id IN (${ids.map(() => "?").join(",")})`, projectId, ...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (ids.some((id) => !byId.has(id))) throw new HttpError(400, "A selected task does not belong to this project");
  const refs = await listRefsForTasks(ctx, ids);
  const knownKeys = { image: new Set(await catalogKeysFor(ctx, "image")), video: new Set(await catalogKeysFor(ctx, "video")) };
  return Promise.all(ids.map((id) => toTask(ctx, byId.get(id)!, knownKeys, refs.get(id))));
}

export async function getTask(ctx: WorkerContext, tid: string): Promise<TaskJson> {
  const row = await first<TaskRow>(ctx.db, "SELECT * FROM tasks WHERE id = ?", tid);
  if (!row) throw new HttpError(404, "Task not found");
  return toTask(ctx, row);
}

export function parseTaskKind(value: unknown): TaskKind {
  if (value === undefined || value === null || value === "image") return "image";
  if (value === "video") return "video";
  throw new HttpError(400, "'kind' must be \"image\" or \"video\"");
}

async function catalogKeysFor(ctx: WorkerContext, kind: TaskKind): Promise<string[]> {
  return (kind === "video" ? (await getVideoCatalog(ctx)).models : (await getCatalog(ctx)).models).map((m) => m.key);
}

export async function createTask(ctx: WorkerContext, projectId: string, name: string, kind: TaskKind = "image"): Promise<TaskJson> {
  await getProject(ctx, projectId);
  const id = newId("t");
  const now = nowIso();
  const defaultModels = JSON.stringify((await catalogKeysFor(ctx, kind)).slice(0, 1));
  await run(ctx.db, "INSERT INTO tasks (id, project_id, name, models, created_at, updated_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?)", id, projectId, name, defaultModels, now, now, kind);
  return getTask(ctx, id);
}

/** Partial update; every provided field is validated before anything is written. */
export async function updateTask(ctx: WorkerContext, tid: string, body: Record<string, unknown>): Promise<TaskJson> {
  const task = await getTask(ctx, tid);
  if ("kind" in body && body.kind !== task.kind) throw new HttpError(400, "'kind' cannot be changed after the task is created");
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  const add = (col: string, val: string | number | null) => { sets.push(`${col} = ?`); values.push(val); };
  if ("name" in body) {
    if (typeof body.name !== "string" || !body.name.trim()) throw new HttpError(400, "'name' must be a non-empty string");
    add("name", body.name.trim().slice(0, 200));
  }
  if ("prompt" in body) {
    if (typeof body.prompt !== "string") throw new HttpError(400, "'prompt' must be a string");
    add("prompt", body.prompt);
  }
  if ("negativePrompt" in body) {
    if (typeof body.negativePrompt !== "string") throw new HttpError(400, "'negativePrompt' must be a string");
    add("negative_prompt", body.negativePrompt);
  }
  if ("size" in body) add("size", validateSize(body.size));
  if ("n" in body) add("n", validateN(body.n));
  if ("seed" in body) add("seed", validateSeed(body.seed));
  if ("promptExtend" in body) {
    if (typeof body.promptExtend !== "boolean") throw new HttpError(400, "'promptExtend' must be boolean");
    add("prompt_extend", body.promptExtend ? 1 : 0);
  }
  if ("models" in body) add("models", JSON.stringify(validateModelKeys(body.models, await catalogKeysFor(ctx, task.kind), true)));
  if ("videoParams" in body) add("video_params", JSON.stringify(mergeVideoParams(task.videoParams, body.videoParams)));
  if (sets.length) {
    add("updated_at", nowIso());
    await run(ctx.db, `UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, ...values, tid);
  }
  return getTask(ctx, tid);
}

export async function deleteTask(ctx: WorkerContext, tid: string): Promise<void> {
  const task = await getTask(ctx, tid);
  await run(ctx.db, "DELETE FROM tasks WHERE id = ?", tid);
  await deletePrefix(ctx.media, assetKey(`projects/${task.projectId}/tasks/${tid}/`));
}
