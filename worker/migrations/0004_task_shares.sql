-- Read-only share links for one task: a frozen JSON snapshot of the selected inputs/results,
-- addressed by the SHA-256 of a random bearer token (the raw token is never stored).
-- Links expire 72 hours after creation by default (1-168, editable) and can be revoked one by one.
CREATE TABLE IF NOT EXISTS task_shares (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_task_shares_task ON task_shares(task_id, created_at);
