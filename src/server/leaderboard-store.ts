/**
 * Cross-run model leaderboard for image or video runs, scoped to everything, one project or one task.
 * Per model: result counts (skipped excluded), failure rate over terminal results, like rate over
 * rated items (each image / video rated individually), and average latency and cost over ok results.
 * Rates are fractions 0..1; likeRate is null when nothing is rated. Sorted by likeRate desc (null last),
 * then average latency asc.
 */
import type { AppContext } from "./app-context.ts";
import { HttpError } from "./http-utils.ts";
import type { ModelResult } from "./run-store.ts";

export const LEADERBOARD_KINDS = ["image", "video"] as const;
export const LEADERBOARD_SCOPES = ["all", "project", "task"] as const;
export type LeaderboardKind = (typeof LEADERBOARD_KINDS)[number];
export type LeaderboardScope = (typeof LEADERBOARD_SCOPES)[number];

export interface LeaderboardQuery {
  kind: LeaderboardKind;
  scope: LeaderboardScope;
  id?: string;
}

export interface LeaderboardRow {
  modelKey: string;
  label: string;
  results: number;
  ok: number;
  errors: number;
  failureRate: number;
  rated: number;
  likes: number;
  dislikes: number;
  likeRate: number | null;
  avgLatencyMs: number | null;
  avgCost: number | null;
}

export interface Leaderboard {
  kind: LeaderboardKind;
  scope: LeaderboardScope;
  id?: string;
  models: LeaderboardRow[];
}

export function parseLeaderboardQuery(q: URLSearchParams): LeaderboardQuery {
  const kind = q.get("kind") ?? "image";
  const scope = q.get("scope") ?? "all";
  if (!LEADERBOARD_KINDS.includes(kind as LeaderboardKind)) throw new HttpError(400, `'kind' must be one of: ${LEADERBOARD_KINDS.join(", ")}`);
  if (!LEADERBOARD_SCOPES.includes(scope as LeaderboardScope)) throw new HttpError(400, `'scope' must be one of: ${LEADERBOARD_SCOPES.join(", ")}`);
  const id = q.get("id") ?? "";
  if (scope !== "all" && !id) throw new HttpError(400, `'id' is required for scope '${scope}'`);
  return { kind: kind as LeaderboardKind, scope: scope as LeaderboardScope, ...(scope !== "all" ? { id } : {}) };
}

/** SQL filter over `runs r JOIN tasks t`; video runs are the ones whose inputs record a mode. */
function scopeFilter(query: LeaderboardQuery): { where: string; args: string[] } {
  const kindSql = query.kind === "video" ? "json_extract(r.inputs, '$.mode') IS NOT NULL" : "json_extract(r.inputs, '$.mode') IS NULL";
  if (query.scope === "project") return { where: `${kindSql} AND t.project_id = ?`, args: [query.id!] };
  if (query.scope === "task") return { where: `${kindSql} AND t.id = ?`, args: [query.id!] };
  return { where: kindSql, args: [] };
}

interface Acc {
  row: LeaderboardRow;
  latencies: number[];
  costs: number[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function getLeaderboard(ctx: AppContext, query: LeaderboardQuery): Leaderboard {
  if (query.scope === "project" && !ctx.db.query("SELECT 1 FROM projects WHERE id = ?").get(query.id!)) throw new HttpError(404, "Project not found");
  if (query.scope === "task" && !ctx.db.query("SELECT 1 FROM tasks WHERE id = ?").get(query.id!)) throw new HttpError(404, "Task not found");
  const { where, args } = scopeFilter(query);
  const results = ctx.db
    .query<{ data: string }, string[]>(`SELECT rr.data FROM run_results rr JOIN runs r ON r.id = rr.run_id JOIN tasks t ON t.id = r.task_id WHERE ${where} ORDER BY r.created_at ASC`)
    .all(...args);
  const ratings = ctx.db
    .query<{ model_key: string; rating: string; n: number }, string[]>(
      `SELECT ir.model_key, ir.rating, COUNT(*) AS n FROM image_ratings ir JOIN runs r ON r.id = ir.run_id JOIN tasks t ON t.id = r.task_id
       WHERE ${where} GROUP BY ir.model_key, ir.rating`,
    )
    .all(...args);

  const byKey = new Map<string, Acc>();
  for (const { data } of results) {
    const result = JSON.parse(data) as ModelResult;
    if (result.status === "skipped") continue;
    let acc = byKey.get(result.modelKey);
    if (!acc) {
      acc = { row: { modelKey: result.modelKey, label: result.label, results: 0, ok: 0, errors: 0, failureRate: 0, rated: 0, likes: 0, dislikes: 0, likeRate: null, avgLatencyMs: null, avgCost: null }, latencies: [], costs: [] };
      byKey.set(result.modelKey, acc);
    }
    acc.row.label = result.label; // the most recent label wins
    acc.row.results++;
    if (result.status === "ok") {
      acc.row.ok++;
      if (typeof result.latencyMs === "number") acc.latencies.push(result.latencyMs);
      if (typeof result.estCost === "number") acc.costs.push(result.estCost);
    } else if (result.status === "error") acc.row.errors++;
  }
  for (const r of ratings) {
    const acc = byKey.get(r.model_key);
    if (!acc) continue;
    if (r.rating === "like") acc.row.likes += r.n;
    else acc.row.dislikes += r.n;
  }

  const models = [...byKey.values()].map(({ row, latencies, costs }) => {
    const terminal = row.ok + row.errors;
    const rated = row.likes + row.dislikes;
    const avgLatency = mean(latencies);
    const avgCost = mean(costs);
    return {
      ...row, rated, failureRate: terminal ? row.errors / terminal : 0, likeRate: rated ? row.likes / rated : null,
      avgLatencyMs: avgLatency === null ? null : Math.round(avgLatency), avgCost: avgCost === null ? null : Math.round(avgCost * 1e6) / 1e6,
    };
  });
  models.sort((a, b) => {
    if (a.likeRate !== b.likeRate) return a.likeRate === null ? 1 : b.likeRate === null ? -1 : b.likeRate - a.likeRate;
    return (a.avgLatencyMs ?? Infinity) - (b.avgLatencyMs ?? Infinity) || a.modelKey.localeCompare(b.modelKey);
  });
  return { kind: query.kind, scope: query.scope, ...(query.id ? { id: query.id } : {}), models };
}
