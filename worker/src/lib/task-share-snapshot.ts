/**
 * Builds the frozen snapshot behind a task share link. Only allow-listed fields are copied
 * (never request payloads, usage, upstream/request ids, model specs or compiled prompts), and
 * media is referenced by index into `assets` (internal rel paths under projects/) so the
 * public view can serve exactly those files and nothing else.
 */
import type { ModelResult, RunInputs } from "../../../src/server/run-store.ts";
import type { RefJson } from "../../../src/server/ref-store.ts";
import type { TaskJson } from "../../../src/server/project-task-store.ts";
import type { VideoParams } from "../../../src/server/video-params-validation.ts";

export const SHARE_FIELD_KEYS = ["prompt", "model", "params", "refs", "timing", "cost"] as const;
export type ShareFieldKey = (typeof SHARE_FIELD_KEYS)[number];
export type ShareFields = Record<ShareFieldKey, boolean>;

export interface ShareRef { asset?: number; media: string; filename: string; bytes: number; role: string; label: string }
export interface ShareMedia { asset: number; kind: "image" | "video"; width?: number; height?: number; durationS?: number }
export interface ShareInputs {
  prompt?: string; negativePrompt?: string;
  params?: { size: string; n: number; seed: number | null; promptExtend: boolean; videoParams?: VideoParams; mode?: string };
  refs?: ShareRef[];
}
export interface ShareResult {
  modelKey: string; label: string; status: string; apiModel?: string; media: ShareMedia[];
  createdAt?: string; latencyMs?: number; submittedAt?: string; estCost?: number; error?: string;
}
export interface ShareGroup { runId: string | null; createdAt?: string; inputs: ShareInputs; results: ShareResult[] }
/** One task's part of a link: its name, kind, the fields chosen for it and its groups. */
export interface ShareTaskSection { taskName: string; kind: "image" | "video"; fields: ShareFields; groups: ShareGroup[] }
export interface ShareSnapshot extends ShareTaskSection { v: 1; assets: string[] }

/** One selected run with its selected results, already verified to belong to the task. */
export interface SelectedRun { runId: string; createdAt: string; inputs: RunInputs; results: ModelResult[] }

/**
 * `/files/<encoded rel path>` -> rel path, accepted only under projects/ with no empty, dot or
 * NUL segments (the same allowlist idea as the /files route). Null for anything else.
 */
export function relPathFromFileUrl(url: string | undefined): string | null {
  if (!url || !url.startsWith("/files/")) return null;
  let segments: string[];
  try {
    segments = url.slice("/files/".length).split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  if (segments.some((s) => s === "" || s === "." || s === ".." || s.includes("\0") || s.includes("/"))) return null;
  const rel = segments.join("/");
  return rel.startsWith("projects/") ? rel : null;
}

/** Dedupes rel paths into the snapshot's asset table and hands back stable indexes. */
export class AssetTable {
  readonly paths: string[] = [];
  private readonly index = new Map<string, number>();
  add(url: string | undefined): number | null {
    const rel = relPathFromFileUrl(url);
    if (rel === null) return null;
    let i = this.index.get(rel);
    if (i === undefined) {
      i = this.paths.length;
      this.paths.push(rel);
      this.index.set(rel, i);
    }
    return i;
  }
}

function shareRefs(refs: RefJson[], assets: AssetTable): ShareRef[] {
  const counters: Record<string, number> = {};
  return refs.map((ref) => {
    const noun = ref.media === "video" ? "Video" : ref.media === "audio" ? "Audio" : "Image";
    counters[noun] = (counters[noun] ?? 0) + 1;
    const asset = assets.add(ref.url);
    return {
      ...(asset !== null ? { asset } : {}),
      media: ref.media, filename: ref.filename, bytes: ref.bytes, role: ref.role, label: `${noun} ${counters[noun]}`,
    };
  });
}

type InputSource = Pick<RunInputs, "prompt" | "negativePrompt" | "size" | "n" | "seed" | "promptExtend" | "refs" | "videoParams" | "mode">;

function shareInputs(src: InputSource, fields: ShareFields, assets: AssetTable): ShareInputs {
  const inputs: ShareInputs = {};
  if (fields.prompt) {
    inputs.prompt = src.prompt;
    inputs.negativePrompt = src.negativePrompt;
  }
  if (fields.params) {
    inputs.params = {
      size: src.size, n: src.n, seed: src.seed, promptExtend: src.promptExtend,
      ...(src.videoParams ? { videoParams: src.videoParams } : {}), ...(src.mode ? { mode: src.mode } : {}),
    };
  }
  if (fields.refs) inputs.refs = shareRefs(src.refs ?? [], assets);
  return inputs;
}

function shareMedia(result: ModelResult, assets: AssetTable): ShareMedia[] {
  const media: ShareMedia[] = [];
  for (const image of result.images ?? []) {
    const asset = assets.add(image.url);
    if (asset !== null) media.push({ asset, kind: "image", width: image.width, height: image.height });
  }
  for (const video of result.videos ?? []) {
    // A slowed edit is internal: it is left out until its speed is restored, and the slow copy
    // kept next to a restored video (`slowed`) is never copied into a link.
    if (video.restore) continue;
    const asset = assets.add(video.url);
    if (asset === null) continue;
    media.push({
      asset, kind: "video",
      ...(video.width !== undefined ? { width: video.width } : {}),
      ...(video.height !== undefined ? { height: video.height } : {}),
      ...(video.durationSec !== undefined ? { durationS: video.durationSec } : {}),
    });
  }
  return media;
}

function shareResult(result: ModelResult, ordinal: number, runCreatedAt: string, fields: ShareFields, assets: AssetTable): ShareResult {
  const out: ShareResult = fields.model
    ? { modelKey: result.modelKey, label: result.label, status: result.status, apiModel: result.apiModel, media: [] }
    : { modelKey: `r${ordinal}`, label: `Result ${ordinal}`, status: result.status, media: [] };
  out.media = shareMedia(result, assets);
  if (fields.timing) {
    out.createdAt = runCreatedAt;
    if (result.latencyMs !== undefined) out.latencyMs = result.latencyMs;
    if (result.submittedAt !== undefined) out.submittedAt = result.submittedAt;
  }
  if (fields.cost && result.estCost !== undefined) out.estCost = result.estCost;
  // Provider error text can name the backend model, so it follows the model field.
  if (fields.model && result.status === "error" && result.error) out.error = result.error;
  return out;
}

/**
 * Groups follow run creation order. With no result selected, the selected input fields come
 * from the task's current state as a single group (runId null) so an inputs-only link still
 * shows what was chosen. Media go into the given asset table, which a project link shares
 * across all its tasks.
 */
export function buildTaskSection(task: TaskJson, fields: ShareFields, runs: SelectedRun[], assets: AssetTable): ShareTaskSection {
  const groups: ShareGroup[] = [];
  if (!runs.length) {
    // Image tasks still carry default video params in TaskJson; they are meaningless there.
    const src: InputSource = task.kind === "video" ? task : { ...task, videoParams: undefined };
    groups.push({ runId: null, ...(fields.timing ? { createdAt: task.updatedAt } : {}), inputs: shareInputs(src, fields, assets), results: [] });
  }
  let ordinal = 0;
  for (const run of [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    groups.push({
      // Groups stay ordered by run time; the time itself is shared only with the timing field.
      runId: run.runId, ...(fields.timing ? { createdAt: run.createdAt } : {}), inputs: shareInputs(run.inputs, fields, assets),
      results: run.results.map((r) => shareResult(r, ++ordinal, run.createdAt, fields, assets)),
    });
  }
  return { taskName: task.name, kind: task.kind, fields, groups };
}

export function buildShareSnapshot(task: TaskJson, fields: ShareFields, runs: SelectedRun[]): ShareSnapshot {
  const assets = new AssetTable();
  const section = buildTaskSection(task, fields, runs, assets);
  return { v: 1, ...section, assets: assets.paths };
}

/** A project link: one section per shared task, all media in one asset table. */
export interface ProjectShareSnapshot { v: 2; projectName: string; assets: string[]; tasks: ShareTaskSection[] }
export type AnyShareSnapshot = ShareSnapshot | ProjectShareSnapshot;
