/**
 * Canvas run/file name rules (pure): strict patterns shared by the Bun server, the Cloudflare
 * Worker and the demo seed scripts, so request values can never escape a run folder.
 */
import { HttpError } from "./http-utils.ts";

/** Run ids come from the canvas clock: `run-YYYYMMDD-HHMMSS`. */
export const RUN_ID_RE = /^run-\d{8}-\d{6}$/;
/** One path segment: starts with a letter/digit, no separators, a known media/JSON extension. */
export const FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(png|jpe?g|webp|mp4|json)$/i;

export const CANVAS_DIR_NAME = "canvas";

export function isRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID_RE.test(value);
}

export function isFileName(value: unknown): value is string {
  return typeof value === "string" && FILE_NAME_RE.test(value) && !value.includes("..");
}

/** Validates a run id from a request; throws 400 otherwise. */
export function requireRunId(value: unknown, field = "run"): string {
  if (!isRunId(value)) throw new HttpError(400, `'${field}' must look like run-YYYYMMDD-HHMMSS`);
  return value;
}

/** Validates a file name from a request; throws 400 otherwise. */
export function requireFileName(value: unknown, field = "file", ext?: RegExp): string {
  if (!isFileName(value)) throw new HttpError(400, `'${field}' must be a plain file name (png, jpg, webp, mp4 or json)`);
  if (ext && !ext.test(value)) throw new HttpError(400, `'${field}' has an unsupported extension`);
  return value;
}

/** The engine's stored path for a run file (mapped to /canvas/output/ by the page). */
export function enginePath(runId: string, file: string): string {
  return `/output/${runId}/${file}`;
}
