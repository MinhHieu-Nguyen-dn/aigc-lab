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

export interface LoginFailureState { failures: number; lockedUntil: string | null }

export async function isLoginLocked(db: D1Database, ip: string): Promise<boolean> {
  return !!(await first(db, "SELECT 1 FROM login_attempts WHERE ip = ? AND locked_until > ?", ip, new Date().toISOString()));
}

/**
 * One atomic upsert: the increment, window reset and lockout are computed in SQL against
 * the stored row (ISO-8601 UTC strings compare chronologically), so parallel wrong-password
 * bursts cannot interleave a read-modify-write and slip extra guesses past the lockout.
 * SQLite evaluates every DO UPDATE expression against the pre-update row, so the lockout
 * CASE sees the same old window_start/failures as the increment CASE.
 */
export async function recordLoginFailure(db: D1Database, ip: string): Promise<LoginFailureState> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const windowCutoff = new Date(now - WINDOW_MS).toISOString();
  const lockUntil = new Date(now + LOCKOUT_MS).toISOString();
  const row = await first<{ failures: number; locked_until: string | null }>(db,
    `INSERT INTO login_attempts (ip, failures, window_start, locked_until) VALUES (?, 1, ?, NULL)
     ON CONFLICT(ip) DO UPDATE SET
       failures = CASE WHEN window_start < ? THEN 1 ELSE failures + 1 END,
       window_start = CASE WHEN window_start < ? THEN excluded.window_start ELSE window_start END,
       locked_until = CASE WHEN (CASE WHEN window_start < ? THEN 1 ELSE failures + 1 END) >= ? THEN ? ELSE NULL END
     RETURNING failures, locked_until`,
    ip, nowIso, windowCutoff, windowCutoff, windowCutoff, MAX_FAILURES, lockUntil);
  await run(db, "DELETE FROM login_attempts WHERE window_start < ? AND (locked_until IS NULL OR locked_until < ?)",
    new Date(now - PRUNE_AFTER_MS).toISOString(), nowIso);
  return { failures: row?.failures ?? 1, lockedUntil: row?.locked_until ?? null };
}

export async function clearLoginFailures(db: D1Database, ip: string): Promise<void> {
  await run(db, "DELETE FROM login_attempts WHERE ip = ?", ip);
}
