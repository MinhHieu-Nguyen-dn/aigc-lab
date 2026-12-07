-- Port of the Bun studio.db schema (src/server/db.ts) to D1, with the later additive
-- columns merged in. Run results are one row per model so parallel completions write
-- independently. lease_until / last_poll_at drive the Worker's step + cron polling.

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, prompt TEXT NOT NULL DEFAULT '', negative_prompt TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '1024*1024', n INTEGER NOT NULL DEFAULT 1, seed INTEGER,
  prompt_extend INTEGER NOT NULL DEFAULT 0, models TEXT NOT NULL DEFAULT '[]',
  kind TEXT NOT NULL DEFAULT 'image', video_params TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS refs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL,
  rel_path TEXT NOT NULL, media TEXT NOT NULL DEFAULT 'image', role TEXT NOT NULL DEFAULT 'ref',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, status TEXT NOT NULL, inputs TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_results (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  model_key TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL,
  lease_until TEXT, last_poll_at TEXT,
  PRIMARY KEY (run_id, model_key)
);
CREATE TABLE IF NOT EXISTS image_ratings (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  model_key TEXT NOT NULL, img_idx INTEGER NOT NULL,
  rating TEXT NOT NULL CHECK (rating IN ('like', 'dislike')), updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, model_key, img_idx)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS translation_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  status TEXT NOT NULL, input TEXT NOT NULL, result TEXT, error TEXT,
  upstream_task_id TEXT, request_id TEXT, request TEXT,
  lease_until TEXT, last_poll_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_refs_task ON refs(task_id);
CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id);
CREATE INDEX IF NOT EXISTS idx_translation_jobs_kind ON translation_jobs(kind, created_at);
