/**
 * Turns stored references into URLs a video model accepts. Wan takes images as base64 data URIs;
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
import { isRecord } from "./http-utils.ts";
import type { VideoCatalogModel } from "./video-catalog-store.ts";
import type { VideoInputRef } from "./video-payload-builder.ts";
import type { RunRefSource } from "./video-run-input-snapshot.ts";

/** Public DashScope workspace host, used when an Alibaba Cloud endpoint's own host has no upload API. */
export const DEFAULT_UPLOAD_ORIGIN = "https://dashscope-intl.aliyuncs.com";
const POLICY_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 300_000;

export interface UploadPolicy {
  policy: string;
  signature: string;
  upload_dir: string;
  upload_host: string;
  oss_access_key_id: string;
  x_oss_object_acl: string;
  x_oss_forbid_overwrite: string;
}

const POLICY_FIELDS = ["policy", "signature", "upload_dir", "upload_host", "oss_access_key_id", "x_oss_object_acl", "x_oss_forbid_overwrite"] as const;

/** Origins to ask for a policy, in order. The key only goes to the endpoint's own origin or Alibaba Cloud's. */
export function policyOrigins(endpoint: string): string[] {
  const url = new URL(endpoint);
  const origins = [url.origin];
  if (url.hostname.endsWith(".aliyuncs.com") && url.origin !== DEFAULT_UPLOAD_ORIGIN) origins.push(DEFAULT_UPLOAD_ORIGIN);
  return origins;
}

function parsePolicy(data: unknown): UploadPolicy | null {
  const policy = isRecord(data) && isRecord(data.data) ? data.data : null;
  if (!policy) return null;
  const out: Record<string, string> = {};
  for (const field of POLICY_FIELDS) {
    const value = policy[field];
    if (typeof value !== "string" && typeof value !== "number") return null;
    out[field] = String(value);
  }
  try {
    const host = new URL(out.upload_host!);
    if (host.protocol !== "https:" && host.protocol !== "http:") return null;
  } catch {
    return null;
  }
  // Every field was checked to be a string above.
  return out as unknown as UploadPolicy;
}

export async function fetchPolicy(endpoint: string, apiKey: string, apiModel: string, stop: AbortSignal): Promise<UploadPolicy> {
  let lastError = "no response";
  for (const origin of policyOrigins(endpoint)) {
    try {
      const url = `${origin}/api/v1/uploads?action=getPolicy&model=${encodeURIComponent(apiModel)}`;
      const signal = AbortSignal.any([AbortSignal.timeout(POLICY_TIMEOUT_MS), stop]);
      const res = await fetch(url, { headers: { authorization: `Bearer ${apiKey}` }, signal });
      const data: unknown = await res.json().catch(() => null);
      if (res.ok) {
        const policy = parsePolicy(data);
        if (policy) return policy;
        lastError = "unexpected getPolicy response";
      } else {
        const message = isRecord(data) && typeof data.message === "string" ? data.message : res.statusText;
        lastError = `HTTP ${res.status}${message ? ` ${message}` : ""}`;
      }
    } catch (err) {
      if (stop.aborted) throw err;
      lastError = (err as Error).message;
    }
  }
  throw new Error(`Temporary upload policy request failed: ${lastError}`);
}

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
    const inline = model.family === "wan" && ref.media === "image";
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
