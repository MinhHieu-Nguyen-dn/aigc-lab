/**
 * Executes ONE image result inside the caller's request (client step or cron) under a lease:
 * synchronous Model Studio call (I/O wait is free on the Free plan), then result images
 * stream into R2 under the run prefix. Mirrors the Bun runner's per-model outcome shape.
 */
import type { ModelResult, ResultImage } from "../../../src/server/run-store.ts";
import { callGeneration, describeGenerationRequest, downloadImage } from "../../../src/server/model-client.ts";
import { buildBody } from "../../../src/server/upstream-payload-builder.ts";
import { extractImageUrls, extractMeta } from "../../../src/server/generation-result-meta.ts";
import { extForFormat, readImageInfo } from "../../../src/server/image-meta.ts";
import { isHighRes } from "../../../src/server/generation-params-validation.ts";
import { MIME_BY_EXT } from "../../../src/server/ref-media-validation.ts";
import type { CatalogModel } from "../../../src/server/catalog-store.ts";
import { originOf } from "../lib/http.ts";
import { assetKey, putBytes } from "../lib/r2.ts";
import { fileUrlFor } from "../lib/files.ts";
import type { WorkerContext } from "../context.ts";
import { modelStudioAuth } from "../context.ts";
import { getCatalog } from "../store/catalog.ts";
import { findRunResult, markResultInterrupted, markRunDoneIfFinished, runExists, saveResult } from "../store/runs.ts";
import { runPrefix, snapshotDataUri } from "./snapshot.ts";

/** 2K output uses the model's 2K price when it has one. */
function priceFor(model: CatalogModel, size: string): number {
  return isHighRes(size) && model.pricePerImage2k !== undefined ? model.pricePerImage2k : model.pricePerImage;
}

export async function executeImageResult(ctx: WorkerContext, runId: string, modelKey: string, leaseToken: string): Promise<void> {
  const found = await findRunResult(ctx, runId, modelKey);
  if (!found) return;
  // We hold the lease, so a still-"running" row means the previous executor died mid-call
  // (its lease expired). Mark it interrupted instead of silently skipping forever.
  if (found.result.status === "running") { await markResultInterrupted(ctx, runId, found.result, leaseToken); return; }
  if (found.result.status !== "pending") return;
  // Results queued before the definition was recorded fall back to the live registry.
  const model = (found.result.modelSpec as CatalogModel | undefined) ?? (await getCatalog(ctx)).models.find((m) => m.key === modelKey);
  const auth = modelStudioAuth(ctx);
  let result: ModelResult = { ...found.result, status: "running" };
  if (!model || !auth) {
    await saveResult(ctx, runId, { ...result, status: "error", error: !auth ? "No API key configured on the server" : "Model no longer in the catalog" }, leaseToken);
    await markRunDoneIfFinished(ctx, runId);
    return;
  }
  if (result.payload) result = { ...result, request: describeGenerationRequest(auth.endpoint, result.payload) };
  await saveResult(ctx, runId, result, leaseToken);
  try {
    const prefix = runPrefix(found.projectId, found.taskId, runId);
    const images: string[] = [];
    for (const ref of found.inputs.refs) {
      const ext = ref.url.match(/\.[a-z0-9]+$/i)?.[0] ?? "";
      images.push(await snapshotDataUri(ctx, { key: assetKey(`${prefix}inputs/${ref.id}${ext}`) }));
    }
    const { body } = buildBody(model, { ...found.inputs }, images);
    const outcome = await callGeneration(auth.endpoint, auth.apiKey, body);
    result = { ...result, latencyMs: outcome.latencyMs, httpStatus: outcome.httpStatus, requestId: outcome.requestId };
    if (!outcome.ok || !outcome.data) {
      result = { ...result, status: "error", error: outcome.error ?? "Request failed" };
    } else {
      const meta = extractMeta(outcome.data);
      result = { ...result, usage: meta.usage, seed: meta.seed ?? found.inputs.seed ?? undefined, rewrittenPrompt: meta.rewrittenPrompt, rewriteStatus: meta.rewriteStatus };
      const urls = extractImageUrls(outcome.data.output);
      if (!urls.length) {
        result = { ...result, status: "error", error: "Response contained no images" };
      } else {
        const dlStart = performance.now();
        const saved: ResultImage[] = [];
        const failures: string[] = [];
        for (const [i, url] of urls.entries()) {
          try {
            const bytes = await downloadImage(url);
            const info = readImageInfo(bytes);
            if (!info) throw new Error(`Downloaded file #${i + 1} is not a recognised image`);
            if (!(await runExists(ctx, runId))) throw new Error("Run was deleted; result discarded");
            const rel = `${prefix}${model.key}-${i}.${extForFormat(info.format)}`;
            await putBytes(ctx.media, assetKey(rel), bytes, MIME_BY_EXT[extForFormat(info.format)]);
            saved.push({ url: fileUrlFor(rel), width: info.width, height: info.height, bytes: bytes.byteLength, origin: originOf(url) });
          } catch (err) {
            failures.push(`image ${i + 1}: ${(err as Error).message}`);
          }
        }
        const imageCount = meta.imageCount ?? urls.length;
        result = {
          ...result, images: saved, imageCount, downloadMs: Math.round(performance.now() - dlStart),
          estCost: Math.round(priceFor(model, found.inputs.size) * imageCount * 1e6) / 1e6,
          ...(saved.length
            ? { status: "ok", ...(failures.length ? { error: `${failures.length} of ${urls.length} image(s) could not be downloaded (${failures.join("; ")})` } : {}) }
            : { status: "error", error: `Generated but could not download any image (${failures.join("; ")})` }),
        };
      }
    }
  } catch (err) {
    result = { ...result, status: "error", error: `Failed to process result: ${(err as Error).message}` };
  }
  await saveResult(ctx, runId, result, leaseToken);
  await markRunDoneIfFinished(ctx, runId);
}
