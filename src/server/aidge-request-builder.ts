/**
 * Builds Alibaba Cloud Aidge RPC requests (API version 2026-04-28) authenticated with an API key.
 * All operations are `POST <endpoint>/` with the action in `x-acs-action` and the parameters as an
 * `application/x-www-form-urlencoded` body (booleans "true"/"false", arrays JSON-encoded).
 *
 * Two auth modes exist and the credential probe picks the one Aidge accepts:
 *  - `authorization-bearer` (default, verified live): header `Authorization: Bearer <key>`
 *  - `acs-bearer`: header `x-acs-bearer-token: <key>` + query `SignatureType=BEARERTOKEN`
 *    (the live gateway answers 403 UnsupportedSignatureType; kept as a fallback)
 * `Format=JSON` is always sent: without it the gateway answers in XML even with `Accept: application/json`.
 * Keep the wire format in this module only, so a format change is a one-file edit.
 * The recorded copy of a request never contains the key.
 */

export const AIDGE_API_VERSION = "2026-04-28";
export const AIDGE_DEFAULT_ENDPOINT = "https://aidge.ap-southeast-1.aliyuncs.com";
export const AIDGE_AUTH_MODES = ["authorization-bearer", "acs-bearer"] as const;
export type AidgeAuthMode = (typeof AIDGE_AUTH_MODES)[number];
export const AIDGE_DEFAULT_AUTH_MODE: AidgeAuthMode = AIDGE_AUTH_MODES[0];
export const HIDDEN_KEY = "<API key hidden>";

export type AidgeParamValue = string | number | boolean | string[] | undefined;
export type AidgeParams = Record<string, AidgeParamValue>;

export interface AidgeConnection {
  endpoint: string;
  apiKey: string;
  authMode: AidgeAuthMode;
}

/** The request as shown to the user: method, URL, headers (key hidden) and encoded params. */
export interface RecordedAidgeRequest {
  method: "POST";
  url: string;
  headers: Record<string, string>;
  params: Record<string, string>;
}

export interface BuiltAidgeRequest {
  action: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  recorded: RecordedAidgeRequest;
}

export function isAidgeAuthMode(value: unknown): value is AidgeAuthMode {
  return typeof value === "string" && (AIDGE_AUTH_MODES as readonly string[]).includes(value);
}

/** ISO 8601 UTC without milliseconds, e.g. `2026-12-01T08:00:00Z`. */
export function acsDate(now = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Form values: booleans as "true"/"false", arrays JSON-encoded, undefined dropped. */
export function encodeParams(params: AidgeParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) continue;
    out[name] = Array.isArray(value) ? JSON.stringify(value) : String(value);
  }
  return out;
}

function requestUrl(endpoint: string, authMode: AidgeAuthMode): string {
  const url = new URL(endpoint);
  url.pathname = url.pathname.replace(/\/+$/, "") + "/";
  url.search = "";
  url.hash = "";
  url.searchParams.set("Format", "JSON");
  if (authMode === "acs-bearer") url.searchParams.set("SignatureType", "BEARERTOKEN");
  return url.toString();
}

function authHeaders(authMode: AidgeAuthMode, key: string): Record<string, string> {
  return authMode === "acs-bearer" ? { "x-acs-bearer-token": key } : { authorization: `Bearer ${key}` };
}

/** Builds the wire request plus a key-free recorded copy carrying the same date and nonce. */
export function buildAidgeRequest(conn: AidgeConnection, action: string, params: AidgeParams): BuiltAidgeRequest {
  const url = requestUrl(conn.endpoint, conn.authMode);
  const common: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/x-www-form-urlencoded",
    "x-acs-action": action,
    "x-acs-version": AIDGE_API_VERSION,
    "x-acs-date": acsDate(),
    "x-acs-signature-nonce": crypto.randomUUID(),
  };
  const encoded = encodeParams(params);
  return {
    action,
    url,
    headers: { ...common, ...authHeaders(conn.authMode, conn.apiKey) },
    body: new URLSearchParams(encoded).toString(),
    recorded: { method: "POST", url, headers: { ...common, ...authHeaders(conn.authMode, HIDDEN_KEY) }, params: encoded },
  };
}
