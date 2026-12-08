/**
 * Sends built Aidge requests and normalises the `{RequestId, Code, Message, Success, Data}` envelope
 * into an outcome. Also the no-cost credential probe: `QueryAsyncTaskResult` for a random, non-existent
 * TaskId, tried with each auth mode until one is not rejected as an invalid key.
 * The API key only ever lives in the wire headers; nothing here logs or returns it.
 */
import {
  AIDGE_AUTH_MODES, AIDGE_DEFAULT_AUTH_MODE, buildAidgeRequest, type AidgeAuthMode, type AidgeConnection, type BuiltAidgeRequest,
} from "./aidge-request-builder.ts";
import { isRecord } from "./http-utils.ts";

export const AIDGE_PROBE_TIMEOUT_MS = 15_000;

export interface AidgeOutcome {
  ok: boolean;
  httpStatus?: number;
  latencyMs: number;
  requestId?: string;
  /** Envelope `Code`, `HTTP <status>`, `NetworkError` or `InvalidResponse`. */
  code?: string;
  message?: string;
  /** Envelope `Data` when it is an object. */
  data?: Record<string, unknown>;
  networkError?: boolean;
}

export type AidgeTestKind = "ok" | "invalid_key" | "unreachable" | "not_opened" | "unexpected";

export interface AidgeTestResult {
  ok: boolean;
  kind: AidgeTestKind;
  message: string;
  httpStatus?: number;
  latencyMs: number;
  authMode?: AidgeAuthMode;
}

const AUTH_CODE = /AccessKey|ApiKey|Unauthori[sz]ed|Signature|BearerToken|SecurityToken/i;

export function errMessage(err: unknown): string {
  if (err instanceof Error) return err.name === "TimeoutError" ? "Request timed out" : err.message;
  return String(err);
}

async function readJsonSafe(res: Response): Promise<Record<string, unknown> | undefined> {
  const text = await res.text();
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export async function sendAidgeRequest(built: BuiltAidgeRequest, timeoutMs: number): Promise<AidgeOutcome> {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let res: Response;
  let envelope: Record<string, unknown> | undefined;
  try {
    res = await fetch(built.url, { method: "POST", headers: built.headers, body: built.body, signal: AbortSignal.timeout(timeoutMs) });
    envelope = await readJsonSafe(res);
  } catch (err) {
    return { ok: false, latencyMs: elapsed(), code: "NetworkError", message: `Network error: ${errMessage(err)}`, networkError: true };
  }
  const base = { httpStatus: res.status, latencyMs: elapsed(), requestId: str(envelope?.RequestId) ?? str(envelope?.requestId) };
  if (!envelope) {
    return { ...base, ok: false, code: res.ok ? "InvalidResponse" : `HTTP ${res.status}`, message: res.ok ? "Aidge returned a non-JSON response" : res.statusText || "Request failed" };
  }
  const code = str(envelope.Code) ?? str(envelope.code);
  const message = str(envelope.Message) ?? str(envelope.message);
  const data = isRecord(envelope.Data) ? envelope.Data : undefined;
  if (!res.ok || envelope.Success === false) {
    return { ...base, ok: false, code: code ?? `HTTP ${res.status}`, message: message ?? "Request failed", data };
  }
  return { ...base, ok: true, code, message, data };
}

/** Network failures, throttling and server-side errors are worth retrying later. */
export function isTransientFailure(outcome: AidgeOutcome): boolean {
  const status = outcome.httpStatus ?? 0;
  return !!outcome.networkError || status === 429 || status >= 500 || /^Throttling/i.test(outcome.code ?? "");
}

export function isAuthFailure(outcome: AidgeOutcome): boolean {
  return outcome.httpStatus === 401 || (outcome.httpStatus === 403 && outcome.code !== "ServiceNotOpened") || AUTH_CODE.test(outcome.code ?? "");
}

/** `Code: Message` for error displays. */
export function describeFailure(outcome: AidgeOutcome): string {
  return outcome.code && !outcome.networkError ? `${outcome.code}: ${outcome.message ?? "Request failed"}` : (outcome.message ?? "Request failed");
}

export function classifyProbe(outcome: AidgeOutcome, authMode: AidgeAuthMode): AidgeTestResult {
  const { httpStatus, latencyMs } = outcome;
  const upstream = outcome.code && !outcome.networkError ? ` (${describeFailure(outcome)})` : "";
  if (outcome.networkError) return { ok: false, kind: "unreachable", message: `Endpoint unreachable: ${outcome.message?.replace(/^Network error: /, "")}`, latencyMs };
  if (outcome.code === "ServiceNotOpened") {
    return { ok: false, kind: "not_opened", httpStatus, latencyMs, message: `API key accepted, but the Aidge service is not activated for this account${upstream}` };
  }
  if (isAuthFailure(outcome)) return { ok: false, kind: "invalid_key", httpStatus, latencyMs, message: `API key rejected${upstream}` };
  const notFound = /Param|NotFound|not.?exist|not found/i.test(`${outcome.code ?? ""} ${outcome.message ?? ""}`);
  // The live gateway reports the unknown probe TaskId as HTTP 200 + Success:false + InvalidParameter.
  if (outcome.ok || (httpStatus !== undefined && httpStatus < 500 && notFound)) {
    return { ok: true, kind: "ok", httpStatus, latencyMs, authMode, message: "API key accepted" };
  }
  return { ok: false, kind: "unexpected", httpStatus, latencyMs, message: `Unexpected response${httpStatus ? ` HTTP ${httpStatus}` : ""}${upstream}` };
}

/**
 * Probes with `preferred` first, then the other mode while the key is reported invalid.
 * Returns the first non-invalid_key result, or the first result when every mode was rejected.
 */
export async function probeAidge(endpoint: string, apiKey: string, preferred: AidgeAuthMode = AIDGE_DEFAULT_AUTH_MODE): Promise<AidgeTestResult> {
  if (!apiKey) return { ok: false, kind: "invalid_key", message: "No Aidge API key configured", latencyMs: 0 };
  const modes = [preferred, ...AIDGE_AUTH_MODES.filter((m) => m !== preferred)];
  let first: AidgeTestResult | undefined;
  for (const authMode of modes) {
    const conn: AidgeConnection = { endpoint, apiKey, authMode };
    const built = buildAidgeRequest(conn, "QueryAsyncTaskResult", { TaskId: `probe-${crypto.randomUUID()}` });
    const result = classifyProbe(await sendAidgeRequest(built, AIDGE_PROBE_TIMEOUT_MS), authMode);
    if (result.kind !== "invalid_key") return result;
    first ??= result;
  }
  return first!;
}
