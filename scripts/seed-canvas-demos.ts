/**
 * Copies recorded ad canvas runs into the data dir so the gallery (/canvas/demos) and the
 * presenter (/canvas/presenter) have something to play. Recordings are not committed.
 *
 *   bun scripts/seed-canvas-demos.ts <recordings/output dir> [--force]
 *
 * Target: `$IMAGES_DIR/canvas/` (default `./images/canvas/`). Only `run-YYYYMMDD-HHMMSS` folders
 * and plain media/JSON file names are copied; an unreadable meta.json is skipped (the server then
 * derives the gallery card from run.json). Existing files are kept unless --force is given.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { canvasRoot, isFileName, isRunId, runFile, runFolder } from "../src/server/canvas-paths.ts";

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function validJsonObject(path: string): boolean {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return !!v && typeof v === "object" && !Array.isArray(v);
  } catch {
    return false;
  }
}

function main(argv: string[]): number {
  const force = argv.includes("--force");
  const source = argv.find((a) => !a.startsWith("--"));
  if (!source || !isDir(source)) {
    console.error("Usage: bun scripts/seed-canvas-demos.ts <recordings/output dir> [--force]");
    return 2;
  }
  const imagesDir = resolve(process.env.IMAGES_DIR || "images");
  const runs = readdirSync(source).filter((name) => isRunId(name) && isDir(join(source, name))).sort();
  if (!runs.length) {
    console.error(`No run-YYYYMMDD-HHMMSS folders found in ${resolve(source)}`);
    return 1;
  }
  let copied = 0, kept = 0, skipped = 0;
  for (const run of runs) {
    runFolder(imagesDir, run, true);
    for (const name of readdirSync(join(source, run))) {
      const from = join(source, run, name);
      if (!isFileName(name) || !statSync(from).isFile()) { skipped++; continue; }
      if (name.endsWith(".json") && !validJsonObject(from)) {
        console.warn(`  skipped ${run}/${name} (not a JSON object)`);
        skipped++;
        continue;
      }
      const to = runFile(imagesDir, run, name);
      if (!force && existsSync(to)) { kept++; continue; }
      copyFileSync(from, to);
      copied++;
    }
    if (!existsSync(runFile(imagesDir, run, "run.json"))) console.warn(`  ${run} has no run.json; it will not appear in the gallery`);
    console.log(`seeded ${run}`);
  }
  console.log(`Done: ${runs.length} runs into ${canvasRoot(imagesDir)} (${copied} copied, ${kept} already present, ${skipped} skipped)`);
  return 0;
}

process.exit(main(process.argv.slice(2)));
