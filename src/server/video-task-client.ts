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
  /** Network errors, timeouts, 429 and 5xx are worth retrying. */
  transient: boolean;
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
    return { ok: false, latencyMs: Math.round(performance.now() - start), error: `Network error: ${errMessage(err)}`, transient: true };
  }
}

/** Submits the task. On success `data.output.task_id` holds the upstream id (see `taskOutput`). */
export function createVideoTask(endpoint: string, apiKey: string, body: VideoUpstreamBody, ossResolve: boolean): Promise<VideoCallOutcome> {
  return call(videoSynthesisUrl(endpoint), { method: "POST", headers: createHeaders(`Bearer ${apiKey}`, ossResolve), body: JSON.stringify(body) }, CREATE_TIMEOUT_MS);
}

export function queryVideoTask(endpoint: string, apiKey: string, taskId: string): Promise<VideoCallOutcome> {
  return call(videoTaskUrl(endpoint, taskId), { method: "GET", headers: { authorization: `Bearer ${apiKey}` } }, QUERY_TIMEOUT_MS);
}

export interface TaskOutput {
  taskId?: string;
  status: string;
  videoUrl?: string;
  code?: string;
  message?: string;
  submitTime?: string;
  endTime?: string;
}

/** Reads `output.{task_id, task_status, video_url, code, message, submit_time, end_time}`. */
export function taskOutput(data: Record<string, unknown> | undefined): TaskOutput {
  const output = isRecord(data?.output) ? data.output : {};
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    taskId: str(output.task_id),
    status: (str(output.task_status) ?? "").toUpperCase(),
    videoUrl: str(output.video_url),
    code: str(output.code),
    message: str(output.message),
    submitTime: str(output.submit_time),
    endTime: str(output.end_time),
  };
}
