/**
 * Read side of the ad canvas on R2:
 *  - the run registry for /canvas/demos and the presenter, grouped from `assets/canvas/`
 *    (live runs) and `demos/` (seeded recordings); run.json is required, meta.json wins
 *    when valid, and the object's uploaded timestamp is the savedAt fallback. Card fields,
 *    size caps and the bare-card fallback come from the shared canvas-run-cards module,
 *    with object sizes from R2 head;
 *  - /canvas/output/<run>/<file> with byte ranges (videos seek), live copy first.
 */
import { errorResponse } from "../lib/http.ts";
import { ASSETS_PREFIX, DEMOS_PREFIX, listKeys, serveR2 } from "../lib/r2.ts";
import { CANVAS_DIR_NAME, isFileName, isRunId } from "../../../src/server/canvas-names.ts";
import { runCardFromFiles, type CanvasRunCard } from "../../../src/server/canvas-run-cards.ts";
import { demoRunKey, liveRunKey } from "./run-keys.ts";

const LIVE_PREFIX = `${ASSETS_PREFIX}${CANVAS_DIR_NAME}/`;

/** Groups `<prefix><run>/<file>` keys by validated run id. */
function groupRuns(keys: string[], prefix: string): Map<string, Set<string>> {
  const runs = new Map<string, Set<string>>();
  for (const key of keys) {
    const rest = key.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) continue;
    const run = rest.slice(0, slash);
    const file = rest.slice(slash + 1);
    if (!isRunId(run) || !isFileName(file)) continue;
    let files = runs.get(run);
    if (!files) runs.set(run, (files = new Set()));
    files.add(file);
  }
  return runs;
}

async function readJson(media: R2Bucket, key: string): Promise<unknown> {
  const obj = await media.get(key);
  if (!obj) return null;
  try {
    return JSON.parse(await obj.text());
  } catch {
    return null;
  }
}

/** GET /canvas/api/runs -> `{runs: CanvasRunCard[]}`, newest first; demos and live runs alike. */
export async function listCanvasRuns(media: R2Bucket): Promise<{ runs: CanvasRunCard[] }> {
  const live = groupRuns(await listKeys(media, LIVE_PREFIX), LIVE_PREFIX);
  const demos = groupRuns(await listKeys(media, DEMOS_PREFIX), DEMOS_PREFIX);
  const runs: CanvasRunCard[] = [];
  for (const runId of new Set([...live.keys(), ...demos.keys()])) {
    // A live copy wins when it has the recording; otherwise fall back to the seeded demo.
    const useLive = live.get(runId)?.has("run.json") ?? false;
    const files = useLive ? live.get(runId) : demos.get(runId);
    if (!files?.has("run.json")) continue;
    const keyOf = useLive ? liveRunKey : demoRunKey;
    const head = await media.head(keyOf(runId, "run.json"));
    if (!head) continue;
    // Object sizes drive the same caps the Bun gallery applies from file stats.
    const metaHead = files.has("meta.json") ? await media.head(keyOf(runId, "meta.json")) : null;
    const card = await runCardFromFiles({
      runId, runSize: head.size, fallbackAt: head.uploaded.getTime(), metaSize: metaHead?.size ?? null,
      readMeta: () => readJson(media, keyOf(runId, "meta.json")),
      readRun: () => readJson(media, keyOf(runId, "run.json")),
    });
    if (card) runs.push(card);
  }
  runs.sort((a, b) => b.savedAt - a.savedAt);
  return { runs };
}

/** GET /canvas/output/<run>/<file>: strict names only; live run first, then the demo copy. */
export async function serveCanvasOutput(media: R2Bucket, runId: string, file: string, range: string | null): Promise<Response> {
  if (!isRunId(runId) || !isFileName(file)) return errorResponse(404, "File not found");
  return (await serveR2(media, liveRunKey(runId, file), range, "no-cache"))
    ?? (await serveR2(media, demoRunKey(runId, file), range, "no-cache"))
    ?? errorResponse(404, "File not found");
}
