/** Reference upload (multipart), reorder and delete; returns the renumbered task. */
import { HttpError, json, readJsonObject } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import { parseRole, MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES } from "../../../src/server/ref-media-validation.ts";
import type { WorkerContext } from "../context.ts";
import { getTask } from "../store/projects.ts";
import { addRef, deleteRef, reorderRefs } from "../store/refs.ts";

export function registerRefRoutes(router: Router<WorkerContext>): void {
  router
    .add("POST", "/api/tasks/:tid/refs", async (req, p, ctx) => {
      const task = await getTask(ctx, p.tid!);
      const declared = Number(req.headers.get("content-length") ?? 0);
      const [limit, noun] = task.kind === "video" ? [MAX_VIDEO_UPLOAD_BYTES, "Reference file"] : [MAX_IMAGE_UPLOAD_BYTES, "Reference image"];
      if (declared > limit + 1024 * 1024) throw new HttpError(413, `${noun} exceeds ${limit / 1024 / 1024}MB`);
      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        throw new HttpError(400, "Expected multipart/form-data with a 'file' field");
      }
      const file = form.get("file");
      if (!(file instanceof File)) throw new HttpError(400, "Missing 'file' field");
      const role = parseRole(form.get("role"));
      return json(await addRef(ctx, task.projectId, task.id, file, { kind: task.kind, role }), 201);
    })
    .add("PUT", "/api/tasks/:tid/refs/order", async (req, p, ctx) => {
      await getTask(ctx, p.tid!);
      await reorderRefs(ctx, p.tid!, (await readJsonObject(req)).ids);
      return json(await getTask(ctx, p.tid!));
    })
    .add("DELETE", "/api/tasks/:tid/refs/:refId", async (_req, p, ctx) => {
      await getTask(ctx, p.tid!);
      await deleteRef(ctx, p.tid!, p.refId!);
      return json(await getTask(ctx, p.tid!));
    });
}
