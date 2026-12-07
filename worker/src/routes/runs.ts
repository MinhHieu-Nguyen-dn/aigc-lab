/**
 * Compile preview, run creation and reads, plus the Worker-only step endpoint the UI
 * drives when /api/capabilities reports runDriver "client". JSON shapes match the Bun API.
 */
import { toCompileResponse } from "./compile-response.ts";
import { json, readJsonObject } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import type { WorkerContext } from "../context.ts";
import { getTask } from "../store/projects.ts";
import { getRun, listRuns } from "../store/runs.ts";
import { compileImageTask, compileVideoTask } from "../runs/compile.ts";
import { startRun } from "../runs/start.ts";
import { pollRunInBackground, stepRun } from "../runs/advance.ts";

export function registerRunRoutes(router: Router<WorkerContext>): void {
  router
    .add("POST", "/api/tasks/:tid/compile", async (req, p, ctx) => {
      const body = await readJsonObject(req);
      if ((await getTask(ctx, p.tid!)).kind === "video") {
        const compiled = await compileVideoTask(ctx, p.tid!, body.models);
        const perModel: Record<string, unknown> = {};
        for (const m of compiled.models) perModel[m.key] = compiled.plans.get(m.key)!;
        return json({ kind: "video", mode: compiled.mode, perModel });
      }
      return json({ kind: "image", ...toCompileResponse(await compileImageTask(ctx, p.tid!, body.models)) });
    })
    .add("POST", "/api/tasks/:tid/runs", async (req, p, ctx) => {
      const body = await readJsonObject(req);
      return json(await startRun(ctx, p.tid!, body.models), 202);
    })
    .add("GET", "/api/tasks/:tid/runs", async (_req, p, ctx) => {
      await getTask(ctx, p.tid!);
      return json(await listRuns(ctx, p.tid!));
    })
    .add("GET", "/api/runs/:rid", async (_req, p, ctx) => {
      const run = await getRun(ctx, p.rid!);
      if (run.kind === "video" && run.status === "running") pollRunInBackground(ctx, run.id);
      return json(run);
    })
    .add("POST", "/api/runs/:rid/step", async (_req, p, ctx) => json(await stepRun(ctx, p.rid!)));
}
