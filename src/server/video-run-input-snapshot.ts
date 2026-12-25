/**
 * Freezes a video run's reference files at run start. Models may wait minutes for a family slot
 * before they upload or inline their refs; meanwhile the user can replace a frame or delete a ref,
 * which removes the stored file. Each ref is hard-linked (copied when linking fails, e.g. across
 * file systems) to `runs/<runId>/inputs/<refId>.<ext>`, and the run reads only from there.
 * With slow-down the uploaded slowed copy is frozen too, in `runs/<runId>/slowed/`, and sent instead
 * of the original, which stays in `inputs/` for the speed restore.
 */
import { constants, copyFileSync, linkSync, mkdirSync, rmSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { AppContext } from "./app-context.ts";
import { HttpError } from "./http-utils.ts";
import { refFileSource } from "./ref-store.ts";
import type { VideoInputRef } from "./video-payload-builder.ts";

/** A snapshotted ref file the run reads from. */
export interface RunRefSource {
  path: string;
  mime: string;
}

export const RUN_INPUTS_DIR = "inputs";
export const RUN_SLOWED_DIR = "slowed";

/** Hard-links a file, or copies it when linking fails. */
function linkOrCopy(src: string, dest: string): void {
  try {
    linkSync(src, dest);
  } catch {
    copyFileSync(src, dest, constants.COPYFILE_FICLONE);
  }
}

/**
 * Links or copies every ref into `<runDirPath>/inputs/`; `slow` replaces the file sent for one of them. On failure the partial snapshot directory is
 * removed and the error rethrown (409 when a ref or its file is gone).
 */
export function snapshotRunInputs(ctx: AppContext, runDirPath: string, refs: VideoInputRef[], slow?: { refId: string; path: string }): Map<string, RunRefSource> {
  const sources = new Map<string, RunRefSource>();
  if (!refs.length) return sources;
  const dir = join(runDirPath, RUN_INPUTS_DIR);
  try {
    mkdirSync(dir, { recursive: true });
    for (const ref of refs) {
      const src = refFileSource(ctx, ref);
      const ext = extname(src.path).toLowerCase().replace(/[^.a-z0-9]/g, "");
      const dest = join(dir, `${ref.id}${ext}`);
      try {
        linkOrCopy(src.path, dest);
      } catch {
        throw new HttpError(409, `Reference file for #${ref.order} (${ref.filename}) is missing on disk`);
      }
      sources.set(ref.id, { path: dest, mime: src.mime });
    }
    const original = slow && sources.get(slow.refId);
    if (slow && original) {
      mkdirSync(join(runDirPath, RUN_SLOWED_DIR), { recursive: true });
      const dest = join(runDirPath, RUN_SLOWED_DIR, basename(original.path));
      linkOrCopy(slow.path, dest);
      sources.set(slow.refId, { path: dest, mime: original.mime });
    }
  } catch (err) {
    rmSync(runDirPath, { recursive: true, force: true });
    throw err;
  }
  return sources;
}
