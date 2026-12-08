/**
 * Brute-force throttle for POST /__auth on the Free plan: a per-IP failed-attempt counter in
 * D1. Ten failures inside a 15-minute window lock the IP out for 15 minutes; the login page
 * shown while locked is identical to the wrong-password page (no oracle). A successful login
 * clears the counter. Stale rows are pruned opportunistically on failure.
 */
import { first, run } from "./lib/d1.ts";

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;
const LOCKOUT_MS = 15 * 60_000;
const PRUNE_AFTER_MS = 24 * 3600_000;

interface AttemptRow { failures: number; window_start: string }

export async function isLoginLocked(db: D1Database, ip: string): Promise<boolean> {
  return !!(await first(db, "SELECT 1 FROM login_attempts WHERE ip = ? AND locked_until > ?", ip, new Date().toISOString()));
}

export async function recordLoginFailure(db: D1Database, ip: string): Promise<void> {
  const now = Date.now();
  const row = await first<AttemptRow>(db, "SELECT failures, window_start FROM login_attempts WHERE ip = ?", ip);
  const fresh = !row || now - Date.parse(row.window_start) > WINDOW_MS;
  const failures = fresh ? 1 : row.failures + 1;
  const windowStart = fresh ? new Date(now).toISOString() : row.window_start;
  const lockedUntil = failures >= MAX_FAILURES ? new Date(now + LOCKOUT_MS).toISOString() : null;
  await run(db,
    `INSERT INTO login_attempts (ip, failures, window_start, locked_until) VALUES (?, ?, ?, ?)
     ON CONFLICT(ip) DO UPDATE SET failures = excluded.failures, window_start = excluded.window_start, locked_until = excluded.locked_until`,
    ip, failures, windowStart, lockedUntil);
  await run(db, "DELETE FROM login_attempts WHERE window_start < ? AND (locked_until IS NULL OR locked_until < ?)",
    new Date(now - PRUNE_AFTER_MS).toISOString(), new Date(now).toISOString());
}

export async function clearLoginFailures(db: D1Database, ip: string): Promise<void> {
  await run(db, "DELETE FROM login_attempts WHERE ip = ?", ip);
}
