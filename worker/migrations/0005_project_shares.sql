-- Read-only share links for several tasks of one project: a frozen JSON snapshot (one section
-- per task, each with its own field selection), addressed by the SHA-256 of a random bearer
-- token like task_shares. Links expire 72 hours after creation by default (1-168, editable) and can be revoked one by one.
-- Deleting the project removes its links; deleting one of its tasks leaves the snapshot as is.
CREATE TABLE IF NOT EXISTS project_shares (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_project_shares_project ON project_shares(project_id, created_at);
