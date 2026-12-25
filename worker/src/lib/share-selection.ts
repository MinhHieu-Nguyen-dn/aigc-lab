/**
 * The selection behind a share link (tasks, their fields and results) and its recovery from a
 * frozen snapshot, for links stored before selections were kept. Pure functions; the store
 * supplies what still exists in the project.
 */
import { SHARE_FIELD_KEYS, type AnyShareSnapshot, type ShareFields, type ShareGroup, type ShareResult, type ShareTaskSection } from "./task-share-snapshot.ts";

export interface ShareTaskSelection { taskId: string; fields: ShareFields; results: { runId: string; modelKey: string }[] }

/**
 * Part of a link that cannot be offered for editing: "deleted" when the task or result is gone,
 * "unknown" when an old snapshot does not say which one it was.
 */
export interface MissingShareItem { kind: "task" | "result"; reason: "deleted" | "unknown"; taskName: string; label?: string }
export interface ShareContent { tasks: ShareTaskSelection[]; missing: MissingShareItem[] }

/** What exists now in the link's project. `runs` needs only the runs the link refers to. */
export interface LiveProject {
  tasks: Map<string, { name: string; kind: string }>;
  runs: Map<string, { taskId: string; modelKeys: Set<string> }>;
}

/** One task of a link before checking what still exists; null marks what could not be identified. */
interface Candidate {
  taskId: string | null; taskName: string; fields: ShareFields;
  results: { runId: string; modelKey: string | null; label: string }[];
}

export const snapshotSections = (snapshot: AnyShareSnapshot): ShareTaskSection[] => (snapshot.v === 2 ? snapshot.tasks : [snapshot]);

/** Every run a link refers to, from its stored selection or, without one, its snapshot. */
export function shareRunIds(snapshot: AnyShareSnapshot, selection: ShareTaskSelection[] | null): string[] {
  const ids = selection
    ? selection.flatMap((t) => t.results.map((r) => r.runId))
    : snapshotSections(snapshot).flatMap((s) => s.groups.flatMap((g) => (g.runId ? [g.runId] : [])));
  return [...new Set(ids)];
}

/** Model key from a stored file `…/runs/<runId>/<modelKey>-<n>.<ext>`. */
function modelKeyFromMedia(result: ShareResult, runId: string, assets: string[]): string | null {
  for (const media of result.media) {
    const match = /\/runs\/([^/]+)\/([^/]+)-\d+\.[^./]+$/.exec(assets[media.asset] ?? "");
    if (match && match[1] === runId) return match[2]!;
  }
  return null;
}

/** Owning task from the runs, then from the paths of the section's own media and references. */
function taskIdOf(section: ShareTaskSection, assets: string[], live: LiveProject): string | null {
  for (const g of section.groups) {
    const run = g.runId ? live.runs.get(g.runId) : undefined;
    if (run) return run.taskId;
  }
  const indexes = section.groups.flatMap((g: ShareGroup) => [...g.results.flatMap((r) => r.media.map((m) => m.asset)), ...(g.inputs.refs ?? []).map((r) => r.asset)]);
  for (const index of indexes) {
    const match = index === undefined ? null : /^projects\/[^/]+\/tasks\/([^/]+)\//.exec(assets[index] ?? "");
    if (match) return match[1]!;
  }
  return null;
}

/** Rebuilds the candidates of an old link. `ownTaskId` is the task of a single-task link. */
function candidatesFromSnapshot(snapshot: AnyShareSnapshot, ownTaskId: string | null, live: LiveProject): Candidate[] {
  const sections = snapshotSections(snapshot);
  const ids = sections.map((s) => (snapshot.v === 1 && ownTaskId ? ownTaskId : taskIdOf(s, snapshot.assets, live)));
  const claimed = new Set(ids);
  return sections.map((section, i) => {
    let taskId = ids[i]!;
    if (taskId === null) {
      // An inputs-only section without references carries only the task's name: use it when it is unambiguous.
      const sameName = [...live.tasks].filter(([id, t]) => !claimed.has(id) && t.name === section.taskName && t.kind === section.kind);
      const ambiguous = sections.some((s, j) => j !== i && ids[j] === null && s.taskName === section.taskName && s.kind === section.kind);
      if (sameName.length === 1 && !ambiguous) taskId = sameName[0]![0];
    }
    return {
      taskId, taskName: section.taskName,
      fields: Object.fromEntries(SHARE_FIELD_KEYS.map((k) => [k, section.fields[k] === true])) as ShareFields,
      results: section.groups.flatMap((g) => (g.runId === null ? [] : g.results.map((r) => ({
        runId: g.runId!, label: r.label,
        // Without the model field the snapshot holds placeholder keys ("r1"), never the real one.
        modelKey: section.fields.model ? r.modelKey : modelKeyFromMedia(r, g.runId!, snapshot.assets),
      })))),
    };
  });
}

/** The link's current selection limited to what still exists, plus what had to be left out. */
export function resolveShareContent(snapshot: AnyShareSnapshot, selection: ShareTaskSelection[] | null, ownTaskId: string | null, live: LiveProject): ShareContent {
  // Selection and snapshot are always written together, so their tasks share the same order.
  const candidates: Candidate[] = selection
    ? selection.map((t, i) => ({
      taskId: t.taskId, fields: t.fields, taskName: live.tasks.get(t.taskId)?.name ?? snapshotSections(snapshot)[i]?.taskName ?? t.taskId,
      results: t.results.map((r) => ({ ...r, label: r.modelKey })),
    }))
    : candidatesFromSnapshot(snapshot, ownTaskId, live);

  const tasks: ShareTaskSelection[] = [];
  const missing: MissingShareItem[] = [];
  for (const { taskId, taskName, fields, results } of candidates) {
    if (taskId === null || !live.tasks.has(taskId)) {
      missing.push({ kind: "task", reason: taskId === null ? "unknown" : "deleted", taskName });
      continue;
    }
    const kept: ShareTaskSelection["results"] = [];
    for (const { runId, modelKey, label } of results) {
      const run = live.runs.get(runId);
      if (run?.taskId === taskId && modelKey !== null && run.modelKeys.has(modelKey)) kept.push({ runId, modelKey });
      else missing.push({ kind: "result", reason: run && modelKey === null ? "unknown" : "deleted", taskName, label });
    }
    tasks.push({ taskId, fields, results: kept });
  }
  return { tasks, missing };
}
