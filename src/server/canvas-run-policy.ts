/**
 * Write/download policy for ad canvas runs (pure; shared by the Bun server and the Worker):
 * the recording body cap for save-json and the result-URL allowlist for save downloads.
 */
import { HttpError } from "./http-utils.ts";

/** Recordings carry shrunk photos and bounded call logs; a few MB is the legitimate ceiling. */
export const MAX_RECORDING_BYTES = 5 * 1024 * 1024;

/** Result objects live on OSS virtual-host or path-style hosts, not on other Alibaba Cloud services. */
const OSS_HOST = /^(?:[a-z0-9-]+\.)?oss-[a-z0-9-]+\.aliyuncs\.com$/i;

/**
 * Validates a generated-result URL: https OSS result hosts only, or the saved endpoint's own
 * origin (the user's configured endpoint, used by the local mock workflow). No credentials.
 */
export function allowedResultUrl(raw: unknown, savedOrigin: string | null | undefined): URL {
  if (typeof raw !== "string" || raw.length > 4096) throw new HttpError(400, "'url' must be a URL string");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "'url' is not a valid URL");
  }
  const oss = url.protocol === "https:" && OSS_HOST.test(url.hostname);
  if (!oss && url.origin !== savedOrigin) throw new HttpError(400, "'url' must be an https Alibaba Cloud OSS result URL");
  if (url.username || url.password) throw new HttpError(400, "'url' must not carry credentials");
  return url;
}
