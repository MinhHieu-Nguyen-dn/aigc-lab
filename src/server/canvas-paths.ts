/**
 * Ad canvas storage layout and name validation. Every canvas file lives in
 * `<imagesDir>/canvas/<runId>/<file>` and is served at `/canvas/output/<runId>/<file>`.
 * Run ids and file names are checked against strict patterns before any path is built,
 * so request values can never escape the run folder (no separators, no dot segments).
 */
import { mkdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { HttpError } from "./http-utils.ts";
import { CANVAS_DIR_NAME, isFileName, isRunId, requireFileName, requireRunId } from "./canvas-names.ts";

export { CANVAS_DIR_NAME, RUN_ID_RE, FILE_NAME_RE, isRunId, isFileName, requireRunId, requireFileName, enginePath } from "./canvas-names.ts";

export function canvasRoot(imagesDir: string): string {
  return resolve(imagesDir, CANVAS_DIR_NAME);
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

