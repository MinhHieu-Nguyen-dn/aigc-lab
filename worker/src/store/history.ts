/**
 * Cross-run image history in D1 (async port of src/server/image-history-store.ts).
 * Filter parsing and response types stay shared with the Bun module; the ZIP download
 * lives in history-zip.ts.
 */
import type { HistoryFilters, HistoryImage, HistoryResponse, ModelSummary, RatingCounts } from "../../../src/server/image-history-store.ts";
import type { ImageRating } from "../../../src/server/image-rating-store.ts";
import type { ModelResult, RunInputs } from "../../../src/server/run-store.ts";
import { HttpError } from "../lib/http.ts";
import { all } from "../lib/d1.ts";
import type { WorkerContext } from "../context.ts";

interface HistoryRow {
  run_id: string;
  created_at: string;
  task_id: string;
  task_name: string;
  project_id: string;
  project_name: string;
  data: string;
  inputs: string;
  ratings: string | null;
}

const emptyCounts = (): RatingCounts => ({ images: 0, likes: 0, dislikes: 0, unrated: 0 });

function tally(counts: RatingCounts, rating: ImageRating | undefined): void {
  counts.images += 1;
  if (rating === "like") counts.likes += 1;
  else if (rating === "dislike") counts.dislikes += 1;
  else counts.unrated += 1;
}

export async function listImageHistory(ctx: WorkerContext, filters: HistoryFilters): Promise<HistoryResponse> {
  // Newest runs first; within a run, results keep their model order. One set-based SELECT
  // (ratings folded in per run via json_group_object) keeps D1 subrequests at one.
  const rows = await all<HistoryRow>(ctx.db,
    `SELECT r.id AS run_id, r.created_at, t.id AS task_id, t.name AS task_name,
            p.id AS project_id, p.name AS project_name, rr.data, r.inputs,
            (SELECT json_group_object(model_key || '#' || img_idx, rating) FROM image_ratings WHERE run_id = r.id) AS ratings
     FROM run_results rr
     JOIN runs r ON r.id = rr.run_id
     JOIN tasks t ON t.id = r.task_id
     JOIN projects p ON p.id = t.project_id
     ORDER BY r.created_at DESC, r.rowid DESC, rr.idx ASC`);

  const projectScope = filters.projectIds?.length ? new Set(filters.projectIds) : null;
  const taskScope = filters.taskIds?.length ? new Set(filters.taskIds) : null;
  const projects = new Map<string, string>();
  const tasks = new Map<string, { id: string; name: string; projectId: string; projectName: string }>();
  const summary = new Map<string, ModelSummary>();
  const images: HistoryImage[] = [];

  for (const row of rows) {
    projects.set(row.project_id, row.project_name);
    if (projectScope && !projectScope.has(row.project_id)) continue;
    tasks.set(row.task_id, { id: row.task_id, name: row.task_name, projectId: row.project_id, projectName: row.project_name });
    if (taskScope && !taskScope.has(row.task_id)) continue;
    const result = JSON.parse(row.data) as ModelResult;
    if (!result.images?.length) continue;
    const ratings = row.ratings ? (JSON.parse(row.ratings) as Record<string, ImageRating>) : {};
    const promptExtend = !!(JSON.parse(row.inputs) as RunInputs).promptExtend;
    const counts =
      summary.get(result.modelKey) ??
      { modelKey: result.modelKey, label: result.label, ...emptyCounts(), promptExtend: { on: emptyCounts(), off: emptyCounts() } };
    summary.set(result.modelKey, counts);

    result.images.forEach((image, imageIndex) => {
      const rating = ratings[`${result.modelKey}#${imageIndex}`];
      tally(counts, rating);
      tally(promptExtend ? counts.promptExtend.on : counts.promptExtend.off, rating);

      if (filters.modelKey && result.modelKey !== filters.modelKey) return;
      if (filters.promptExtend !== undefined && promptExtend !== filters.promptExtend) return;
      if (filters.rating && (rating ?? "unrated") !== filters.rating) return;
      images.push({
        runId: row.run_id,
        taskId: row.task_id,
        taskName: row.task_name,
        projectId: row.project_id,
        projectName: row.project_name,
        createdAt: row.created_at,
        modelKey: result.modelKey,
        modelLabel: result.label,
        apiModel: result.apiModel,
        imageIndex,
        image: rating ? { ...image, rating } : image,
      });
    });
  }

  return {
    images,
    models: [...summary.values()].sort((a, b) => a.label.localeCompare(b.label)),
    projects: [...projects].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    tasks: [...tasks.values()].sort((a, b) => a.projectName.localeCompare(b.projectName) || a.name.localeCompare(b.name)),
  };
}

// ---------------------------------------------------------------------------
// History ZIP download (port of history-zip-download.ts; R2 replaces the disk).
// ---------------------------------------------------------------------------

/** Classic ZIP limits, same values as src/server/zip-stream.ts. */
export { buildHistoryZip } from "./history-zip.ts";
