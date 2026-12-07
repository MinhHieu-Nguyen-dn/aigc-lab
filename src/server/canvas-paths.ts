/**
 * Ad canvas storage layout and name validation. Every canvas file lives in
 * `<imagesDir>/canvas/<runId>/<file>` and is served at `/canvas/output/<runId>/<file>`.
 * Run ids and file names are checked against strict patterns before any path is built,
 * so request values can never escape the run folder (no separators, no dot segments).
 */
import { mkdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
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

export function canvasRoot(imagesDir: string): string {
  return resolve(imagesDir, CANVAS_DIR_NAME);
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

/** Absolute run folder (validated id); optionally created. */
export function runFolder(imagesDir: string, runId: string, create = false): string {
  const dir = join(canvasRoot(imagesDir), requireRunId(runId));
  if (create) mkdirSync(dir, { recursive: true });
  return dir;
}

/** Absolute path of a validated file inside a validated run folder. */
export function runFile(imagesDir: string, runId: string, file: string, field = "file"): string {
  const root = runFolder(imagesDir, runId);
  const target = resolve(root, requireFileName(file, field));
  // Defence in depth: the patterns already exclude separators and dot segments.
  if (!target.startsWith(root + sep)) throw new HttpError(400, `'${field}' is not inside the run folder`);
  return target;
}

/** The engine's stored path for a run file (mapped to /canvas/output/ by the page). */
export function enginePath(runId: string, file: string): string {
  return `/output/${runId}/${file}`;
}
