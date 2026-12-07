#!/usr/bin/env node
/**
 * Sets the Worker's upstream credentials as secrets WITHOUT ever printing values.
 * Reads the local Bun app's credential files and pipes each value straight into
 * `wrangler secret put <NAME>` on stdin. Prints only "set <NAME>: ok" / "FAILED".
 *
 *   node scripts/set-secrets.mjs [imagesDir]
 *
 * Default imagesDir: /Users/nmhieu/repos/local_AIGC/images
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workerDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const imagesDir = resolve(process.argv[2] ?? "/Users/nmhieu/repos/local_AIGC/images");

function readJson(name) {
  try { return JSON.parse(readFileSync(resolve(imagesDir, name), "utf8")); } catch { return null; }
}

function put(name, value) {
  if (typeof value !== "string" || !value.trim()) {
    console.log(`set ${name}: skipped (no value)`);
    return true;
  }
  const res = spawnSync("npx", ["wrangler", "secret", "put", name], {
    cwd: workerDir, input: value.trim(), encoding: "utf8",
  });
  if (res.status === 0) {
    console.log(`set ${name}: ok`);
    return true;
  }
  // Never echo secret material: report only the failure status.
  console.log(`set ${name}: FAILED`);
  return false;
}

const ms = readJson("credentials.json");
const aidge = readJson("aidge-credentials.json");
let ok = true;
ok = put("MODEL_STUDIO_ENDPOINT", ms?.global?.endpoint) && ok;
ok = put("MODEL_STUDIO_API_KEY", ms?.global?.apiKey) && ok;
ok = put("AIDGE_ENDPOINT", aidge?.endpoint) && ok;
ok = put("AIDGE_API_KEY", aidge?.apiKey) && ok;
ok = put("AIDGE_AUTH_MODE", aidge?.authMode) && ok;
process.exit(ok ? 0 : 1);
