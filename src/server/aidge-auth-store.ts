/**
 * Aidge auth persistence in `<images>/aidge-credentials.json` (always mode 0600), kept apart
 * from the Model Studio `credentials.json`. Shape: `{endpoint, apiKey, authMode}`.
 * Effective key: stored key, else env `AIDGE_API_KEY`; endpoint: stored, else env `AIDGE_ENDPOINT`,
 * else the Singapore default. Keys leave this module unmasked only through `resolveAidgeConnection`,
 * which is used for upstream calls. Nothing here logs keys.
 */
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AIDGE_DEFAULT_AUTH_MODE, AIDGE_DEFAULT_ENDPOINT, isAidgeAuthMode, type AidgeAuthMode, type AidgeConnection } from "./aidge-request-builder.ts";
import { HttpError, isRecord } from "./http-utils.ts";
import { maskKey, sameOrigin } from "./model-studio-auth-store.ts";

export const AIDGE_AUTH_FILE = "aidge-credentials.json";

export interface StoredAidgeAuth {
  endpoint: string;
  apiKey: string;
  authMode: AidgeAuthMode;
}

export interface AidgeAuthView {
  endpoint: string;
  apiKeyMasked: string;
  hasKey: boolean;
  source: "stored" | "env" | "none";
  authMode: AidgeAuthMode;
}

function filePath(imagesDir: string): string {
  return join(imagesDir, AIDGE_AUTH_FILE);
}

/** Accepts a full http(s) URL or a bare host; keeps origin + path without trailing slash. */
export function normaliseAidgeEndpoint(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new HttpError(400, "Aidge endpoint must not be empty");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new HttpError(400, `Aidge endpoint is not a valid URL: ${trimmed}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new HttpError(400, "Aidge endpoint must use http or https");
  if (!url.hostname) throw new HttpError(400, "Aidge endpoint has no host");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

/** Endpoint used when none is stored: env `AIDGE_ENDPOINT` when valid, else the default. */
export function defaultAidgeEndpoint(): string {
  const raw = process.env.AIDGE_ENDPOINT?.trim();
  if (!raw) return AIDGE_DEFAULT_ENDPOINT;
  try {
    return normaliseAidgeEndpoint(raw);
  } catch {
    return AIDGE_DEFAULT_ENDPOINT;
  }
}

export const envAidgeKey = (): string => process.env.AIDGE_API_KEY?.trim() ?? "";

export function loadAidgeAuth(imagesDir: string): StoredAidgeAuth | null {
  const path = filePath(imagesDir);
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    // A hand-made file may be group/world readable; tighten it on first load.
    if ((statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600);
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`${AIDGE_AUTH_FILE} is unreadable or corrupt: ${(err as Error).message}`);
  }
  if (!isRecord(raw) || typeof raw.endpoint !== "string") return null;
  return {
    endpoint: raw.endpoint,
    apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
    authMode: isAidgeAuthMode(raw.authMode) ? raw.authMode : AIDGE_DEFAULT_AUTH_MODE,
  };
}

/** Atomic write: temp file created with 0600, then renamed; chmod enforced afterwards. */
export function saveAidgeAuth(imagesDir: string, data: StoredAidgeAuth): void {
  const path = filePath(imagesDir);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  chmodSync(path, 0o600);
}

export function deleteAidgeAuth(imagesDir: string): void {
  rmSync(filePath(imagesDir), { force: true });
}

/** Endpoint + key used for upstream calls; the key is "" when none is configured. */
export function resolveAidgeConnection(imagesDir: string): AidgeConnection & { source: AidgeAuthView["source"] } {
  const stored = loadAidgeAuth(imagesDir);
  const endpoint = stored?.endpoint ?? defaultAidgeEndpoint();
  const authMode = stored?.authMode ?? AIDGE_DEFAULT_AUTH_MODE;
  if (stored?.apiKey) return { endpoint, apiKey: stored.apiKey, authMode, source: "stored" };
  // The env key belongs to the env/default endpoint; never pair it with a different stored host.
  const key = sameOrigin(endpoint, defaultAidgeEndpoint()) ? envAidgeKey() : "";
  return { endpoint, apiKey: key, authMode, source: key ? "env" : "none" };
}

export function aidgeAuthView(imagesDir: string): AidgeAuthView {
  const { endpoint, apiKey, authMode, source } = resolveAidgeConnection(imagesDir);
  return { endpoint, apiKeyMasked: maskKey(apiKey), hasKey: !!apiKey, source, authMode };
}
