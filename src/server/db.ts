/**
 * SQLite (bun:sqlite) database: schema creation and id generation.
 * Run results are stored one row per model so parallel model completions
 * update independent rows.
 */
import { Database } from "bun:sqlite";
import { join } from "node:path";

const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, prompt TEXT NOT NULL DEFAULT '', negative_prompt TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '1024*1024', n INTEGER NOT NULL DEFAULT 1, seed INTEGER,
  prompt_extend INTEGER NOT NULL DEFAULT 0, models TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS refs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL,
  rel_path TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, status TEXT NOT NULL, inputs TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_results (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  model_key TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (run_id, model_key)
);
CREATE TABLE IF NOT EXISTS image_ratings (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  model_key TEXT NOT NULL, img_idx INTEGER NOT NULL,
  rating TEXT NOT NULL CHECK (rating IN ('like', 'dislike')), updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, model_key, img_idx)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_refs_task ON refs(task_id);
CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id);
CREATE TABLE IF NOT EXISTS translation_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  status TEXT NOT NULL, input TEXT NOT NULL, result TEXT, error TEXT,
  upstream_task_id TEXT, request_id TEXT, request TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_translation_jobs_kind ON translation_jobs(kind, created_at);
`;

export function openDatabase(imagesDir: string): Database {
  const db = new Database(join(imagesDir, "studio.db"), { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  addMissingColumns(db);
  return db;
}

/** Columns added after the first release; each is additive with a default so existing rows keep working. */
const ADDED_COLUMNS: { table: string; column: string; definition: string }[] = [
  { table: "tasks", column: "kind", definition: "TEXT NOT NULL DEFAULT 'image'" },
  { table: "tasks", column: "video_params", definition: "TEXT NOT NULL DEFAULT '{}'" },
  { table: "refs", column: "media", definition: "TEXT NOT NULL DEFAULT 'image'" },
  { table: "refs", column: "role", definition: "TEXT NOT NULL DEFAULT 'ref'" },
];

/** Idempotent migration: adds each missing column (guarded by PRAGMA table_info), never touching data. */
function addMissingColumns(db: Database): void {
  for (const { table, column, definition } of ADDED_COLUMNS) {
    const existing = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
    if (!existing.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** Short url-safe id with a type prefix, e.g. `p_1a2b3c4d5e6f`. */
export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
