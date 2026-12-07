/**
 * Freezes a run's reference files at start: every ref is copied inside R2 into
 * assets/projects/<pid>/tasks/<tid>/runs/<runId>/inputs/<refId>.<ext>, so editing or
 * deleting refs while models wait cannot change the run (same guarantee as the Bun
 * hard-link snapshot). Steps read only from the snapshot.
 */
import type { RefJson } from "../../../src/server/ref-store.ts";
import { HttpError } from "../lib/http.ts";
import { assetKey, copyObject, deletePrefix } from "../lib/r2.ts";
import type { WorkerContext } from "../context.ts";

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

/** Reads a snapshotted ref as a base64 data URI (Wan image inputs; capped at upload). */
export async function snapshotDataUri(ctx: WorkerContext, source: SnapshotRef): Promise<string> {
  const obj = await ctx.media.get(source.key);
  if (!obj) throw new HttpError(409, "A reference file of this run expired before the model ran");
  const mime = obj.httpMetadata?.contentType ?? "application/octet-stream";
  const bytes = new Uint8Array(await obj.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return `data:${mime};base64,${btoa(binary)}`;
}
