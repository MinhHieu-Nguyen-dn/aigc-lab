/**
 * Reference upload, reorder and delete; returns the renumbered task. Two upload shapes:
 * multipart (compat, small files) and a raw body with filename/role in the query — the
 * Workers UI uses the raw path so large video refs stream into R2 without double buffering.
 */
import { HttpError, json, readJsonBody } from "../lib/http.ts";
import type { Router } from "../../../src/server/router.ts";
import { parseRole, MAX_IMAGE_UPLOAD_BYTES, WORKER_MAX_VIDEO_UPLOAD_BYTES } from "../../../src/server/ref-media-validation.ts";
import type { WorkerContext } from "../context.ts";
import { getTask } from "../store/projects.ts";
import { addRef, deleteRef, reorderRefs } from "../store/refs.ts";
import { addRefStream } from "../store/refs-stream-upload.ts";

export function registerRefRoutes(router: Router<WorkerContext>): void {
  router
    .add("POST", "/api/tasks/:tid/refs", async (req, p, ctx) => {
      try {
        const task = await getTask(ctx, p.tid!);
        const declared = Number(req.headers.get("content-length") ?? 0);
        const [limit, noun] = task.kind === "video" ? [WORKER_MAX_VIDEO_UPLOAD_BYTES, "Reference file"] : [MAX_IMAGE_UPLOAD_BYTES, "Reference image"];
        if (declared > limit + 1024 * 1024) throw new HttpError(413, `${noun} exceeds ${limit / 1024 / 1024}MB`);
        if (!/^multipart\/form-data\b/i.test(req.headers.get("content-type") ?? "")) {
          // Raw-body mode: the file IS the body; filename and role ride in the query string.
          if (!req.body) throw new HttpError(400, "Missing upload body");
          const length = Number(req.headers.get("content-length"));
          if (!Number.isFinite(length) || length <= 0) throw new HttpError(411, "A content-length is required for raw uploads");
          const q = new URL(req.url).searchParams;
          const filename = q.get("filename") ?? "";
          if (!filename) throw new HttpError(400, "A 'filename' query parameter is required for raw uploads");
          return json(await addRefStream(ctx, task.projectId, task.id, req.body, filename, parseRole(q.get("role")), length, task.kind), 201);
        }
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
      } catch (err) {
        // Release an unread request body before the error response so workerd never reads
        // it after the response is sent. A locked body (streaming upload in flight) rejects
        // cancel(); that path drains or cancels its own reader before throwing.
        await req.body?.cancel().catch(() => undefined);
        throw err;
      }
    })
    .add("PUT", "/api/tasks/:tid/refs/order", async (req, p, ctx) => {
      await getTask(ctx, p.tid!);
      await reorderRefs(ctx, p.tid!, (await readJsonBody(req)).ids);
      return json(await getTask(ctx, p.tid!));
    })
    .add("DELETE", "/api/tasks/:tid/refs/:refId", async (_req, p, ctx) => {
      await getTask(ctx, p.tid!);
      await deleteRef(ctx, p.tid!, p.refId!);
      return json(await getTask(ctx, p.tid!));
    });
}
