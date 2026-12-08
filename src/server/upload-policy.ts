/**
 * DashScope temporary-upload policy (pure): `getPolicy` request and validation, shared by the
 * Bun uploader and the Cloudflare Worker uploader. The key only ever goes to the saved
 * endpoint's own origin or, for intl/Singapore endpoints, Alibaba Cloud's public intl upload host.
 */
import { isRecord } from "./http-utils.ts";

/** Public intl (Singapore) DashScope host, used when an intl endpoint's own host has no upload API. */
export const DEFAULT_UPLOAD_ORIGIN = "https://dashscope-intl.aliyuncs.com";
const POLICY_TIMEOUT_MS = 30_000;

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

const isAlibabaHost = (hostname: string): boolean => hostname.endsWith(".aliyuncs.com");

/** `dashscope-intl` itself, or an Alibaba Cloud host with an `ap-southeast-1` (Singapore) label. */
const isIntlHost = (hostname: string): boolean =>
  hostname === new URL(DEFAULT_UPLOAD_ORIGIN).hostname || (isAlibabaHost(hostname) && hostname.split(".").includes("ap-southeast-1"));

/**
 * Origins to ask for a policy, in order. A policy (and the oss:// file it yields) is bound to a
 * region, so only intl/Singapore endpoints may fall back to the intl host.
 */
export function policyOrigins(endpoint: string): string[] {
  const url = new URL(endpoint);
  const origins = [url.origin];
  if (isIntlHost(url.hostname) && url.origin !== DEFAULT_UPLOAD_ORIGIN) origins.push(DEFAULT_UPLOAD_ORIGIN);
  return origins;
}

/** Explains a missing fallback for Alibaba Cloud endpoints outside the intl/Singapore region. */
function regionHint(endpoint: string): string {
  const { hostname } = new URL(endpoint);
  if (!isAlibabaHost(hostname) || isIntlHost(hostname)) return "";
  return `. ${hostname} is not an intl/Singapore (ap-southeast-1) endpoint, so ${DEFAULT_UPLOAD_ORIGIN} was not tried: ` +
    "files uploaded there cannot be read from another region. Check the saved endpoint.";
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
  throw new Error(`Temporary upload policy request failed: ${lastError}${regionHint(endpoint)}`);
}

