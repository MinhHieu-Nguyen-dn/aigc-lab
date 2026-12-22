/**
 * Turns stored references into URLs a video model accepts. Wan takes images as base64 data URIs
 * (models taking more than MAX_INLINE_IMAGE_REFS images, like HappyWan, upload them instead);
 * every other ref (all PixVerse/Vidu media, Wan video/audio) goes through DashScope's temporary
 * upload: `getPolicy` (Bearer key) on the saved endpoint's origin, a multipart POST to the returned
 * OSS `upload_host` (no key sent there), then `oss://<key>` in the request plus the
 * `X-DashScope-OssResourceResolve: enable` header. An upload is bound to the model named in
 * getPolicy, so URLs are cached per (ref, API model) for one run only.
 * Files are read from the run's input snapshot; uploads stream from disk (no in-memory copy) and
 * every request is aborted when the app stops.
 */
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { fetchPolicy, policyOrigins, DEFAULT_UPLOAD_ORIGIN, type UploadPolicy } from "./upload-policy.ts";

export { fetchPolicy, policyOrigins, DEFAULT_UPLOAD_ORIGIN, type UploadPolicy } from "./upload-policy.ts";
import { inlinesImageRefs } from "./video-catalog-optional-fields.ts";
import type { VideoCatalogModel } from "./video-catalog-store.ts";
import type { VideoInputRef } from "./video-payload-builder.ts";
import type { RunRefSource } from "./video-run-input-snapshot.ts";

const UPLOAD_TIMEOUT_MS = 300_000;

export async function uploadFile(policy: UploadPolicy, filename: string, source: RunRefSource, stop: AbortSignal): Promise<string> {
  const key = `${policy.upload_dir}/${filename}`;
  const form = new FormData();
  form.append("OSSAccessKeyId", policy.oss_access_key_id);
  form.append("Signature", policy.signature);
  form.append("policy", policy.policy);
  form.append("x-oss-object-acl", policy.x_oss_object_acl);
  form.append("x-oss-forbid-overwrite", policy.x_oss_forbid_overwrite);
  form.append("key", key);
  form.append("success_action_status", "200");
  // Bun.file is a lazy, disk-backed Blob: the body streams from the snapshot instead of being buffered.
  form.append("file", Bun.file(source.path, { type: source.mime }), filename);
  const signal = AbortSignal.any([AbortSignal.timeout(UPLOAD_TIMEOUT_MS), stop]);
  const res = await fetch(policy.upload_host, { method: "POST", body: form, signal });
  if (!res.ok) throw new Error(`Temporary upload failed with HTTP ${res.status}`);
  return `oss://${key}`;
}

/** One per run: shares uploads between models of the same API model id and inlined images between Wan models. */
export class VideoMediaResolver {
  private readonly cache = new Map<string, Promise<string>>();

  /**
   * @param sources snapshotted ref files of the run, by ref id
   * @param stop aborted on app stop so no upload keeps the process alive
   */
  constructor(
    private readonly sources: Map<string, RunRefSource>,
    private readonly endpoint: string,
    private readonly apiKey: string,
    private readonly stop: AbortSignal,
  ) {}

  /** Resolves all refs of one model; returns the URL map and whether any URL is an `oss://` upload. */
  async resolve(model: VideoCatalogModel, apiModel: string, refs: VideoInputRef[]): Promise<{ urls: Map<string, string>; ossResolve: boolean }> {
    const urls = new Map<string, string>();
    for (const ref of refs) urls.set(ref.id, await this.urlFor(model, apiModel, ref));
    return { urls, ossResolve: [...urls.values()].some((u) => u.startsWith("oss://")) };
  }

  private urlFor(model: VideoCatalogModel, apiModel: string, ref: VideoInputRef): Promise<string> {
    const inline = inlinesImageRefs(model) && ref.media === "image";
    const cacheKey = inline ? `${ref.id}|inline` : `${ref.id}|${apiModel}`;
    let pending = this.cache.get(cacheKey);
    if (!pending) {
      pending = inline ? Promise.resolve(this.dataUri(ref)) : this.upload(apiModel, ref);
      this.cache.set(cacheKey, pending);
      // A failed upload must not poison the cache for another model of the same run.
      pending.catch(() => this.cache.delete(cacheKey));
    }
    return pending;
  }

  private source(ref: VideoInputRef): RunRefSource {
    const source = this.sources.get(ref.id);
    if (!source) throw new Error(`Reference #${ref.order} (${ref.filename}) is not part of this run's inputs`);
    return source;
  }

  /** Wan images only (capped at upload), so reading them into memory is bounded. */
  private dataUri(ref: VideoInputRef): string {
    const { path, mime } = this.source(ref);
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      throw new Error(`Reference file for #${ref.order} (${ref.filename}) is missing from the run inputs`);
    }
    return `data:${mime};base64,${bytes.toString("base64")}`;
  }

  private async upload(apiModel: string, ref: VideoInputRef): Promise<string> {
    const source = this.source(ref);
    const ext = extname(ref.filename).slice(1).toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
    const policy = await fetchPolicy(this.endpoint, this.apiKey, apiModel, this.stop);
    return uploadFile(policy, `${ref.id}.${ext}`, source, this.stop);
  }
}
