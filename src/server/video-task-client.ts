/**
 * HTTP client for Model Studio asynchronous video synthesis: create a task (`X-DashScope-Async: enable`)
 * and query it via `GET /api/v1/tasks/{id}`. Both URLs live on the origin of the saved (image) endpoint.
 * The API key is only placed in the Authorization header; it is never logged or echoed, and the
 * recorded request shows `Bearer <API key hidden>` with the headers actually sent.
 */
import type { RecordedRequest } from "./model-client.ts";
import { isRecord } from "./http-utils.ts";
import type { VideoUpstreamBody } from "./video-payload-builder.ts";

export const VIDEO_SYNTHESIS_PATH = "/api/v1/services/aigc/video-generation/video-synthesis";
export const CREATE_TIMEOUT_MS = 30_000;
export const QUERY_TIMEOUT_MS = 30_000;
export const TERMINAL_TASK_STATUSES = ["SUCCEEDED", "FAILED", "CANCELED", "UNKNOWN"];

export function videoSynthesisUrl(endpoint: string): string {
  return new URL(endpoint).origin + VIDEO_SYNTHESIS_PATH;
}

export function videoTaskUrl(endpoint: string, taskId: string): string {
  return `${new URL(endpoint).origin}/api/v1/tasks/${encodeURIComponent(taskId)}`;
}

function createHeaders(authorization: string, ossResolve: boolean): Record<string, string> {
  return {
    authorization, "content-type": "application/json", "x-dashscope-async": "enable",
    ...(ossResolve ? { "x-dashscope-ossresourceresolve": "enable" } : {}),
  };
}

export function describeVideoRequest(endpoint: string, body: VideoUpstreamBody, ossResolve: boolean): RecordedRequest {
  return { method: "POST", url: videoSynthesisUrl(endpoint), headers: createHeaders("Bearer <API key hidden>", ossResolve), body };
}

export interface VideoCallOutcome {
  ok: boolean;
  httpStatus?: number;
  latencyMs: number;
  requestId?: string;
  /** `code: message` from the error body, or a network/timeout description. */
  error?: string;
  /** Network errors, timeouts, 429 and 5xx are worth retrying (polls; see `submitRetryDelayMs` for creates). */
  transient: boolean;
  /** No response within the deadline: the request may still have been processed upstream. */
  timedOut?: boolean;
  data?: Record<string, unknown>;
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.name === "TimeoutError" ? "Request timed out" : err.message;
  return String(err);
}

async function call(url: string, init: RequestInit, timeoutMs: number): Promise<VideoCallOutcome> {
  const start = performance.now();
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let data: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(text);
      data = isRecord(parsed) ? parsed : undefined;
    } catch {
      data = undefined;
    }
    const latencyMs = Math.round(performance.now() - start);
    const requestId = typeof data?.request_id === "string" ? data.request_id : undefined;
    const transient = res.status === 429 || res.status >= 500;
    if (!res.ok) {
      const code = typeof data?.code === "string" ? data.code : `HTTP ${res.status}`;
      const message = typeof data?.message === "string" ? data.message : res.statusText || "Request failed";
      return { ok: false, httpStatus: res.status, latencyMs, requestId, error: `${code}: ${message}`, transient, data };
    }
    if (!data) return { ok: false, httpStatus: res.status, latencyMs, requestId, error: "Upstream returned a non-JSON response", transient: false };
    return { ok: true, httpStatus: res.status, latencyMs, requestId, transient: false, data };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return { ok: false, latencyMs: Math.round(performance.now() - start), error: `Network error: ${errMessage(err)}`, transient: true, ...(timedOut ? { timedOut } : {}) };
  }
}

/** Submits the task. On success `data.output.task_id` holds the upstream id (see `taskOutput`). */
export async function createVideoTask(endpoint: string, apiKey: string, body: VideoUpstreamBody, ossResolve: boolean): Promise<VideoCallOutcome> {
  const init = { method: "POST", headers: createHeaders(`Bearer ${apiKey}`, ossResolve), body: JSON.stringify(body) };
  const outcome = await call(videoSynthesisUrl(endpoint), init, CREATE_TIMEOUT_MS);
  if (!outcome.timedOut) return outcome;
  return { ...outcome, error: "Create request timed out: the task may have been created upstream; check Model Studio console before running again" };
}

export const SUBMIT_MAX_ATTEMPTS = 6;
export const SUBMIT_RETRY_BASE_MS = 5_000;
export const SUBMIT_RETRY_MAX_DELAY_MS = 60_000;
/** No retry is scheduled to start later than this after the first attempt. */
export const SUBMIT_RETRY_WINDOW_MS = 180_000;

/** Only an HTTP 429/5xx answer is resubmitted: after a timeout or network error the task may exist and bill. */
export function isRetryableSubmit(outcome: VideoCallOutcome): boolean {
  const status = outcome.httpStatus ?? 0;
  return !outcome.ok && (status === 429 || status >= 500);
}

/**
 * Exponential backoff before the next create attempt, or null when the outcome is final.
 * `attempts` counts the create calls already made, `elapsedMs` runs from the first one.
 */
export function submitRetryDelayMs(outcome: VideoCallOutcome, attempts: number, elapsedMs: number, baseMs = SUBMIT_RETRY_BASE_MS): number | null {
  if (!isRetryableSubmit(outcome) || attempts >= SUBMIT_MAX_ATTEMPTS) return null;
  const delayMs = Math.min(baseMs * 2 ** (attempts - 1), SUBMIT_RETRY_MAX_DELAY_MS);
  return elapsedMs + delayMs <= SUBMIT_RETRY_WINDOW_MS ? delayMs : null;
}

/** Error recorded when a create call is final; says how often a rate-limited/5xx submit was tried. */
export function submitErrorMessage(outcome: VideoCallOutcome, attempts: number): string {
  const error = outcome.error ?? "Request failed";
  return attempts > 1 && isRetryableSubmit(outcome) ? `${error} (gave up after ${attempts} attempts)` : error;
}

export function queryVideoTask(endpoint: string, apiKey: string, taskId: string): Promise<VideoCallOutcome> {
  return call(videoTaskUrl(endpoint, taskId), { method: "GET", headers: { authorization: `Bearer ${apiKey}` } }, QUERY_TIMEOUT_MS);
}

export interface TaskOutput {
  taskId?: string;
  status: string;
  videoUrl?: string;
  /** Signed URL of the final frame when the request set `return_last_frame` (HappyWan). */
  lastFrameUrl?: string;
  code?: string;
  message?: string;
  submitTime?: string;
  endTime?: string;
}

/** Reads `output.{task_id, task_status, video_url, last_frame_url, code, message, submit_time, end_time}`. */
export function taskOutput(data: Record<string, unknown> | undefined): TaskOutput {
  const output = isRecord(data?.output) ? data.output : {};
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    taskId: str(output.task_id),
    status: (str(output.task_status) ?? "").toUpperCase(),
    videoUrl: str(output.video_url),
    lastFrameUrl: str(output.last_frame_url),
    code: str(output.code),
    message: str(output.message),
    submitTime: str(output.submit_time),
    endTime: str(output.end_time),
  };
}
