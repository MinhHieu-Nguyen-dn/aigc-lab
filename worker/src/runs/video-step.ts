/**
 * Advances ONE video result: pending -> resolve refs (data URI or streamed oss:// upload)
 * and submit the async task; running -> query the task, and on SUCCEEDED stream the MP4
 * into R2. Family concurrency is enforced by counting submitted results across all runs.
 * Called by client steps, poll-on-read and the cron tick; a D1 lease prevents double work.
 */
import type { ModelResult } from "../../../src/server/run-store.ts";
import type { VideoCatalogModel } from "../../../src/server/video-catalog-store.ts";
import { FAMILY_CONCURRENCY } from "../../../src/server/video-family-gate.ts";
import { abbreviatedRefUrl, buildVideoBody, type VideoInputRef } from "../../../src/server/video-payload-builder.ts";
import { createVideoTask, describeVideoRequest, queryVideoTask, taskOutput, type TaskOutput } from "../../../src/server/video-task-client.ts";
import { estimateVideoCost, outputSeconds } from "../../../src/server/video-cost-estimate.ts";
import { originOf } from "../lib/http.ts";
import { all } from "../lib/d1.ts";
import { assetKey, putStream } from "../lib/r2.ts";
import { fileUrlFor } from "../lib/files.ts";
import type { WorkerContext } from "../context.ts";
import { modelStudioAuth, type ModelStudioAuth } from "../context.ts";
import { getVideoCatalog } from "../store/catalog.ts";
import { findRunResult, markRunDoneIfFinished, runExists, saveResult, touchResultPoll } from "../store/runs.ts";
import { runPrefix, snapshotDataUri, type SnapshotRef } from "./snapshot.ts";
import { uploadSnapshotToOss } from "./oss-upload.ts";

const MAX_VIDEO_TASK_AGE_MS = 24 * 60 * 60_000;
const VIDEO_POLL_GIVE_UP_MS = 30 * 60_000;
const RETRYABLE_POLL_STATUSES = [401, 403];
const VIDEO_DOWNLOAD_LIMIT = 500 * 1024 * 1024;
const VIDEO_DOWNLOAD_TIMEOUT_MS = 300_000;

async function familyRunningCount(ctx: WorkerContext, models: VideoCatalogModel[], family: string): Promise<number> {
  const keys = models.filter((m) => m.family === family).map((m) => m.key);
  if (!keys.length) return 0;
  const rows = await all<{ n: number }>(ctx.db,
    `SELECT COUNT(*) AS n FROM run_results WHERE json_extract(data, '$.status') = 'running'
     AND json_extract(data, '$.upstreamTaskId') IS NOT NULL AND model_key IN (${keys.map(() => "?").join(",")})`, ...keys);
  return rows[0]?.n ?? 0;
}

function snapshotFor(prefix: string, ref: VideoInputRef): SnapshotRef {
  const ext = (ref.filename.match(/\.[a-z0-9]+$/i)?.[0] ?? "").toLowerCase();
  return { key: assetKey(prefix + "inputs/" + ref.id + ext) };
}

async function resolveUrls(ctx: WorkerContext, auth: ModelStudioAuth, model: VideoCatalogModel, apiModel: string, prefix: string, refs: VideoInputRef[]): Promise<{ urls: Map<string, string>; ossResolve: boolean }> {
  const urls = new Map<string, string>();
  for (const ref of refs) {
    const source = snapshotFor(prefix, ref);
    if (model.family === "wan" && ref.media === "image") {
      urls.set(ref.id, await snapshotDataUri(ctx, source));
    } else {
      const ext = (ref.filename.match(/\.[a-z0-9]+$/i)?.[0] ?? ".bin").slice(1).toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
      urls.set(ref.id, await uploadSnapshotToOss(ctx, auth, apiModel, source, `${ref.id}.${ext}`));
    }
  }
  return { urls, ossResolve: [...urls.values()].some((u) => u.startsWith("oss://")) };
}

async function submitVideo(ctx: WorkerContext, runId: string, modelKey: string): Promise<void> {
  const found = await findRunResult(ctx, runId, modelKey);
  if (!found || found.result.status !== "pending") return;
  const models = (await getVideoCatalog(ctx)).models;
  const model = models.find((m) => m.key === modelKey);
  const auth = modelStudioAuth(ctx);
  if (!model || !auth) {
    await saveResult(ctx, runId, { ...found.result, status: "error", error: !auth ? "No API key configured on the server" : "Model no longer in the catalog" });
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  if ((await familyRunningCount(ctx, models, model.family)) >= FAMILY_CONCURRENCY[model.family]) return; // retry next tick
  const genInputs = found.inputs as import("../../../src/server/video-payload-builder.ts").VideoGenerationInputs;
  const prefix = runPrefix(found.projectId, found.taskId, runId);
  let result: ModelResult = { ...found.result, status: "running" };
  await saveResult(ctx, runId, result);
  try {
    const { urls, ossResolve } = await resolveUrls(ctx, auth, model, result.apiModel, prefix, genInputs.refs);
    const { body } = buildVideoBody(model, genInputs, (ref) => urls.get(ref.id)!);
    const shown = buildVideoBody(model, genInputs, abbreviatedRefUrl).body;
    result = { ...result, request: describeVideoRequest(auth.endpoint, shown, ossResolve) };
    const submittedAt = new Date().toISOString();
    const outcome = await createVideoTask(auth.endpoint, auth.apiKey, body, ossResolve);
    result = { ...result, submittedAt, submitLatencyMs: outcome.latencyMs, httpStatus: outcome.httpStatus, requestId: outcome.requestId };
    if (!outcome.ok) result = { ...result, status: "error", error: outcome.error ?? "Request failed" };
    else {
      const out = taskOutput(outcome.data);
      if (!out.taskId) result = { ...result, status: "error", error: "Model Studio accepted the request but returned no task_id" };
      else result = { ...result, upstreamTaskId: out.taskId, taskStatus: out.status || "PENDING" };
    }
  } catch (err) {
    result = { ...result, status: "error", error: `Failed to submit the video task: ${(err as Error).message.split(auth.apiKey).join("***")}` };
  }
  await saveResult(ctx, runId, result);
  await touchResultPoll(ctx, runId, modelKey);
  await markRunDoneIfFinished(ctx, runId);
}

/** Streams the MP4 into R2, checking the ftyp box on the first chunk and enforcing the size cap. */
async function downloadVideo(ctx: WorkerContext, url: string, rel: string): Promise<number> {
  // workerd has no redirect:"error"; manual + !ok rejects redirects like the Bun server did.
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(VIDEO_DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`Download failed with HTTP ${res.status} (the result URL may have expired)`);
  const declared = Number(res.headers.get("content-length"));
  if (declared > VIDEO_DOWNLOAD_LIMIT) throw new Error("Video is larger than 500 MB");
  const reader = res.body.getReader();
  const first = await reader.read();
  if (first.done || first.value.byteLength < 12 || String.fromCharCode(...first.value.subarray(4, 8)) !== "ftyp") {
    await reader.cancel().catch(() => undefined);
    throw new Error("Downloaded file is not an MP4 video");
  }
  let bytes = first.value.byteLength;
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(first.value); },
    async pull(c) {
      const { done, value } = await reader.read();
      if (done) { c.close(); return; }
      bytes += value.byteLength;
      if (bytes > VIDEO_DOWNLOAD_LIMIT) { c.error(new Error("Video is larger than 500 MB")); await reader.cancel().catch(() => undefined); return; }
      c.enqueue(value);
    },
  });
  await putStream(ctx.media, assetKey(rel), body, "video/mp4", Number.isFinite(declared) && declared > 0 ? declared : undefined);
  return bytes;
}

function latencyFrom(result: ModelResult, out: TaskOutput): number | undefined {
  const parse = (t?: string) => (t ? Date.parse(t.replace(" ", "T")) : NaN);
  const upstream = parse(out.endTime) - parse(out.submitTime);
  if (Number.isFinite(upstream) && upstream >= 0) return Math.round(upstream);
  const submitted = result.submittedAt ? Date.parse(result.submittedAt) : NaN;
  return Number.isFinite(submitted) ? Date.now() - submitted : undefined;
}

async function pollVideo(ctx: WorkerContext, runId: string, modelKey: string): Promise<void> {
  const found = await findRunResult(ctx, runId, modelKey);
  if (!found || found.result.status !== "running" || !found.result.upstreamTaskId) return;
  let result = found.result;
  const taskId = result.upstreamTaskId;
  if (!taskId) return;
  const submitted = result.submittedAt ? Date.parse(result.submittedAt) : NaN;
  if (Number.isFinite(submitted) && Date.now() - submitted > MAX_VIDEO_TASK_AGE_MS) {
    await saveResult(ctx, runId, { ...result, status: "error", error: "Timeout: the video task did not finish within 24 hours" });
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  const auth = modelStudioAuth(ctx);
  if (!auth) return retryOrFail(ctx, runId, result, "No API key configured on the server");
  const outcome = await queryVideoTask(auth.endpoint, auth.apiKey, taskId);
  await touchResultPoll(ctx, runId, modelKey);
  if (!outcome.ok) {
    if (outcome.transient || RETRYABLE_POLL_STATUSES.includes(outcome.httpStatus ?? 0)) return retryOrFail(ctx, runId, result, outcome.error ?? "Request failed");
    await saveResult(ctx, runId, { ...result, status: "error", error: outcome.error ?? "Task query failed" });
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  const out = taskOutput(outcome.data);
  if (out.status === "SUCCEEDED") return completeVideo(ctx, runId, found, out, outcome.data?.usage);
  if (["FAILED", "CANCELED", "UNKNOWN"].includes(out.status)) {
    const reason = out.code || out.message ? `${out.code ?? out.status}: ${out.message ?? "no message"}` : `Task ${out.status.toLowerCase()}`;
    await saveResult(ctx, runId, { ...result, status: "error", taskStatus: out.status, error: reason, usage: outcome.data?.usage });
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  if (out.status && out.status !== result.taskStatus) {
    result = { ...result, taskStatus: out.status, pollFailingSince: undefined };
    await saveResult(ctx, runId, result);
  }
}

async function retryOrFail(ctx: WorkerContext, runId: string, result: ModelResult, message: string): Promise<void> {
  const since = result.pollFailingSince ?? Date.now();
  if (Date.now() - since < VIDEO_POLL_GIVE_UP_MS) {
    await saveResult(ctx, runId, { ...result, pollFailingSince: since });
    return;
  }
  await saveResult(ctx, runId, { ...result, status: "error", error: `Gave up polling after 30 minutes of failures: ${message}` });
  await markRunDoneIfFinished(ctx, runId);
}

async function completeVideo(ctx: WorkerContext, runId: string, found: NonNullable<Awaited<ReturnType<typeof findRunResult>>>, out: TaskOutput, usage: unknown): Promise<void> {
  const base: ModelResult = { ...found.result, taskStatus: out.status, usage, latencyMs: latencyFrom(found.result, out), pollFailingSince: undefined };
  if (!out.videoUrl) {
    await saveResult(ctx, runId, { ...base, status: "error", error: "Task succeeded but returned no video_url" });
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  if (!(await runExists(ctx, runId))) return;
  const rel = `${runPrefix(found.projectId, found.taskId, runId)}${base.modelKey}-0.mp4`;
  const dlStart = performance.now();
  let bytes: number;
  try {
    bytes = await downloadVideo(ctx, out.videoUrl, rel);
  } catch (err) {
    await saveResult(ctx, runId, { ...base, status: "error", error: `Generated but could not download the video: ${(err as Error).message}` });
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  const models = (await getVideoCatalog(ctx)).models;
  const model = models.find((m) => m.key === base.modelKey);
  const params = found.inputs.videoParams;
  const durationSec = outputSeconds(usage, model?.family) ?? params?.duration;
  const estCost = model && params
    ? estimateVideoCost({ model, catalog: models, resolution: params.resolution, audio: params.audio, requestedSeconds: params.duration, usage })
    : undefined;
  await saveResult(ctx, runId, {
    ...base, status: "ok", downloadMs: Math.round(performance.now() - dlStart),
    videos: [{ url: fileUrlFor(rel), bytes, ...(durationSec !== undefined ? { durationSec } : {}), origin: originOf(out.videoUrl) }],
    ...(estCost !== undefined ? { estCost } : {}),
  });
  await markRunDoneIfFinished(ctx, runId);
}

/** One unit of video work for the step driver / cron. */
export async function executeVideoResult(ctx: WorkerContext, runId: string, modelKey: string): Promise<void> {
  const found = await findRunResult(ctx, runId, modelKey);
  if (!found) return;
  if (found.result.status === "pending") return submitVideo(ctx, runId, modelKey);
  if (found.result.status === "running" && found.result.upstreamTaskId) return pollVideo(ctx, runId, modelKey);
}
