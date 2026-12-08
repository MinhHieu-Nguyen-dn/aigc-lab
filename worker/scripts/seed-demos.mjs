#!/usr/bin/env node
/**
 * Seeds recorded ad canvas runs into the remote R2 bucket so /canvas/demos and the
 * presenter have something to play on the Worker deployment. Node ESM, no TS imports.
 *
 *   node scripts/seed-demos.mjs [recordingsDir]
 *
 * Default recordingsDir: /Users/nmhieu/repos/video-production-canvas/recordings/output.
 * Uploads each valid file with `npx wrangler r2 object put aigc-lab-media/demos/<run>/<file>
 * --file <abs path> --remote --content-type <mime>` from the worker/ directory. Only
 * run-YYYYMMDD-HHMMSS folders and plain media/JSON names are uploaded; non-object JSON is
 * skipped. Run it after `wrangler deploy` (the controller does the actual seeding).
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUN_RE = /^run-\d{8}-\d{6}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(png|jpe?g|webp|mp4|json)$/i;
const BUCKET = "aigc-lab-media";
const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".mp4": "video/mp4", ".json": "application/json",
};
const DEFAULT_SOURCE = "/Users/nmhieu/repos/video-production-canvas/recordings/output";
const workerDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const mimeOf = (name) => MIME[name.slice(name.lastIndexOf(".")).toLowerCase()] ?? "application/octet-stream";

function validJsonObject(path) {
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    return !!v && typeof v === "object" && !Array.isArray(v);
  } catch {
    return false;
  }
}

function main() {
  const source = resolve(process.argv[2] ?? DEFAULT_SOURCE);
  if (!isDir(source)) {
    console.error(`Usage: node scripts/seed-demos.mjs [recordingsDir] — not a directory: ${source}`);
    return 2;
  }
  const runs = readdirSync(source).filter((name) => RUN_RE.test(name) && isDir(join(source, name))).sort();
  if (!runs.length) {
    console.error(`No run-YYYYMMDD-HHMMSS folders found in ${source}`);
    return 1;
  }
  let uploaded = 0, skipped = 0, failed = 0;
  for (const run of runs) {
    let runUploaded = 0, hasRunJson = false;
    for (const name of readdirSync(join(source, run))) {
      const from = join(source, run, name);
      if (!FILE_RE.test(name) || name.includes("..") || !isFile(from)) { skipped++; continue; }
      if (name.endsWith(".json") && !validJsonObject(from)) { skipped++; continue; }
      const args = [
        "wrangler", "r2", "object", "put", `${BUCKET}/demos/${run}/${name}`,
        "--file", from, "--remote", "--content-type", mimeOf(name),
      ];
      const res = spawnSync("npx", args, { cwd: workerDir, encoding: "utf8" });
      if (res.status !== 0) {
        failed++;
        console.error(`  FAILED ${run}/${name}: ${(res.stderr || res.stdout || "wrangler failed").trim().split("\n").pop()}`);
        continue;
      }
      uploaded++;
      runUploaded++;
      if (name === "run.json") hasRunJson = true;
    }
    if (!hasRunJson) console.warn(`  ${run} has no run.json; it will not appear in the gallery`);
    console.log(`seeded ${run} (${runUploaded} files)`);
  }
  console.log(`Done: ${runs.length} runs -> r2://${BUCKET}/demos/ (${uploaded} uploaded, ${skipped} skipped, ${failed} failed)`);
  return failed ? 1 : 0;
}

process.exit(main());
