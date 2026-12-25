/**
 * Freezes a run's reference files at start: every ref is copied inside R2 into
 * assets/projects/<pid>/tasks/<tid>/runs/<runId>/inputs/<refId>.<ext>, so editing or
 * deleting refs while models wait cannot change the run (same guarantee as the Bun
 * hard-link snapshot). Steps read only from the snapshot. A slowed-down run also gets
 * slowed/<refId>.<ext>, which the model receives in place of the original.
 */
import type { RefJson } from "../../../src/server/ref-store.ts";
import type { RunInputs } from "../../../src/server/run-store.ts";
import type { TaskJson } from "../../../src/server/project-task-store.ts";
import { extOf, missingSlowInput, slowInputName } from "../../../src/server/video-slow-down.ts";
import { HttpError } from "../lib/http.ts";
import { assetKey, copyObject, deletePrefix } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";
import { bytesToBase64 } from "../lib/base64.ts";
import { fileUrlFor } from "../lib/files.ts";

export interface SnapshotRef { key: string }

export const runPrefix = (pid: string, tid: string, runId: string): string => `projects/${pid}/tasks/${tid}/runs/${runId}/`;

export async function snapshotRefs(ctx: WorkerContext, pid: string, tid: string, runId: string, refs: RefJson[]): Promise<Map<string, SnapshotRef>> {
  const sources = new Map<string, SnapshotRef>();
  if (!refs.length) return sources;
  const prefix = runPrefix(pid, tid, runId);
  try {
    for (const ref of refs) {
      const rel = decodeURIComponent(ref.url.slice("/files/".length));
      const ext = (rel.match(/\.[a-z0-9]+$/i)?.[0] ?? "").toLowerCase();
      const dest = `${prefix}inputs/${ref.id}${ext}`;
      const ok = await copyObject(ctx.media, assetKey(rel), assetKey(dest));
      if (!ok) throw new HttpError(409, `Reference file for #${ref.order} (${ref.filename}) expired or is missing`);
      sources.set(ref.id, { key: assetKey(dest) });
    }
  } catch (err) {
    await deletePrefix(ctx.media, assetKey(prefix));
    throw err;
  }
  return sources;
}

interface SlowInput { ref: RefJson; factor: number }
type TaskIds = Pick<TaskJson, "id" | "projectId">;

/** Where the browser's slowed copy of a reference waits for the next run. */
export const slowInputRel = (task: TaskIds, slow: SlowInput): string =>
  `projects/${task.projectId}/tasks/${task.id}/slow/${slowInputName(slow.ref, slow.factor)}`;

/** Key of the slowed copy inside a run. */
export const slowedKey = (prefix: string, ref: Pick<RefJson, "id" | "filename">): string =>
  assetKey(`${prefix}slowed/${ref.id}.${extOf(ref.filename)}`);

/** 400 when no slowed copy was uploaded for this reference and factor. */
export async function assertSlowInput(ctx: WorkerContext, task: TaskIds, slow: SlowInput): Promise<void> {
  if (!(await ctx.media.head(assetKey(slowInputRel(task, slow))))) throw missingSlowInput(slow.factor);
}

/** Copies the slowed reference into the run and describes it for the stored inputs. */
export async function snapshotSlowInput(ctx: WorkerContext, task: TaskIds, runId: string, slow: SlowInput): Promise<NonNullable<RunInputs["slow"]>> {
  const prefix = runPrefix(task.projectId, task.id, runId);
  try {
    const copied = await copyObject(ctx.media, assetKey(slowInputRel(task, slow)), slowedKey(prefix, slow.ref));
    if (!copied) throw missingSlowInput(slow.factor);
  } catch (err) {
    await deletePrefix(ctx.media, assetKey(prefix));
    throw err;
  }
  return { refId: slow.ref.id, factor: slow.factor, sourceUrl: fileUrlFor(`${prefix}inputs/${slow.ref.id}.${extOf(slow.ref.filename)}`) };
}

/** Reads a snapshotted ref as a base64 data URI (Wan image inputs; capped at upload). */
export async function snapshotDataUri(ctx: WorkerContext, source: SnapshotRef): Promise<string> {
  const obj = await ctx.media.get(source.key);
  if (!obj) throw new HttpError(409, "A reference file of this run expired before the model ran");
  const mime = obj.httpMetadata?.contentType ?? "application/octet-stream";
  const bytes = new Uint8Array(await obj.arrayBuffer());
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}
