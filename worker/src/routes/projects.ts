/** Project and task CRUD endpoints (same shapes as the Bun server). */
import { json, readJsonObject, requireName } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import type { WorkerContext } from "../context.ts";
import {
  createProject, createTask, deleteProject, deleteTask, getTask, listProjects, listTasks, parseTaskKind, renameProject, updateTask,
} from "../store/projects.ts";

export function registerProjectTaskRoutes(router: Router<WorkerContext>): void {
  router
    .add("GET", "/api/projects", async (_req, _p, ctx) => json(await listProjects(ctx)))
    .add("POST", "/api/projects", async (req, _p, ctx) => json(await createProject(ctx, requireName(await readJsonObject(req))), 201))
    .add("PATCH", "/api/projects/:pid", async (req, p, ctx) => json(await renameProject(ctx, p.pid!, requireName(await readJsonObject(req)))))
    .add("DELETE", "/api/projects/:pid", async (_req, p, ctx) => {
      await deleteProject(ctx, p.pid!);
      return json({ ok: true });
    })
    .add("GET", "/api/projects/:pid/tasks", async (_req, p, ctx) => json(await listTasks(ctx, p.pid!)))
    .add("POST", "/api/projects/:pid/tasks", async (req, p, ctx) => {
      const body = await readJsonObject(req);
      return json(await createTask(ctx, p.pid!, requireName(body), parseTaskKind(body.kind)), 201);
    })
    .add("GET", "/api/tasks/:tid", async (_req, p, ctx) => json(await getTask(ctx, p.tid!)))
    .add("PATCH", "/api/tasks/:tid", async (req, p, ctx) => json(await updateTask(ctx, p.tid!, await readJsonObject(req))))
    .add("DELETE", "/api/tasks/:tid", async (_req, p, ctx) => {
      await deleteTask(ctx, p.tid!);
      return json({ ok: true });
    });
}
