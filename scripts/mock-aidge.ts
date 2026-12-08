/**
 * Mock Alibaba Cloud Aidge RPC server (ImageTranslationPro, VideoTranslation, QueryAsyncTaskResult)
 * for local/browser testing and the API tests.
 *
 * Start:   bun run mock:aidge                 (http://127.0.0.1:4198)
 *          MOCK_AIDGE_PORT=4300 bun run mock:aidge
 * Then in Global settings set the Aidge endpoint to http://127.0.0.1:4198 and the key to `good-aidge-key`.
 *
 * Behaviour (POST /, action from `x-acs-action` header or `?Action=`; params form-urlencoded):
 *  - JSON envelope only with `?Format=JSON` (XML otherwise, like the live gateway);
 *  - key accepted via `x-acs-bearer-token` (+ `?SignatureType=BEARERTOKEN`) or `Authorization: Bearer`;
 *    `authModes` restricts which mode is accepted. Wrong/missing key -> 401 InvalidApiKey.
 *  - ImageTranslationPro: ImageUrl containing "fail" -> 400 ImageDownloadFailed; containing "nodownload" ->
 *    result file URL answers 404; otherwise a PNG served by this mock, with text areas. With `Async=true` it
 *    returns only a TaskId; the query then answers like the live service: QUEUED/IN_PROGRESS, then COMPLETED with
 *    `Result` as a JSON string with camelCase keys. ImageUrl containing "unreachable" -> the task ends FAILED.
 *  - VideoTranslation: returns a TaskId. QueryAsyncTaskResult: IN_PROGRESS for the first `inProgressPolls`
 *    queries, then COMPLETED (Result is a JSON string with mock-served mp4/mp3 URLs), or "failed" when the
 *    VideoUrl contains "fail". Unknown TaskId -> 400 InvalidParameter "task not found".
 *  - `state.queryErrors`: the next N QueryAsyncTaskResult calls answer 503 (transient failure test hook).
 * Debug: GET /__mock/requests lists received RPC requests; DELETE clears them.
 */
import { solidPng } from "./mock-model-studio.ts";

export const MOCK_AIDGE_GOOD_KEY = "good-aidge-key";
type AuthMode = "acs-bearer" | "authorization-bearer";

export interface MockAidgeRequest {
  action: string;
  authMode: AuthMode | "none";
  status: number;
  /** Values of x-acs-version / x-acs-date / x-acs-signature-nonce / content-type. */
  headers: Record<string, string>;
  params: Record<string, string>;
}

export interface MockAidgeOptions {
  port?: number;
  authModes?: AuthMode[];
  inProgressPolls?: number;
}

/** Tiny byte payloads standing in for the result media (not decodable media, just recognisable bytes). */
export const MOCK_MP4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d]);
export const MOCK_MP3 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x64]);

interface MockTask { videoUrl: string; capabilities: string; queries: number }
interface MockImageTask { params: Record<string, string>; queries: number }

const envelope = (status: number, code: string, message: string, data?: unknown) =>
  Response.json({ RequestId: crypto.randomUUID(), Code: code, Message: message, Success: status < 400, ...(data !== undefined ? { Data: data } : {}) }, { status });

export function startMockAidge(opts: MockAidgeOptions = {}) {
  const requests: MockAidgeRequest[] = [];
  const tasks = new Map<string, MockTask>();
  const imageTasks = new Map<string, MockImageTask>();
  const state = { queryErrors: 0, inProgressPolls: opts.inProgressPolls ?? 2 };
  const authModes = opts.authModes ?? ["acs-bearer", "authorization-bearer"];
  let base = "";

  function detectAuth(req: Request, url: URL): AuthMode | "none" {
    if (req.headers.get("x-acs-bearer-token") === MOCK_AIDGE_GOOD_KEY && url.searchParams.get("SignatureType") === "BEARERTOKEN") return "acs-bearer";
    if (req.headers.get("authorization") === `Bearer ${MOCK_AIDGE_GOOD_KEY}`) return "authorization-bearer";
    return "none";
  }

  function imageTranslation(p: Record<string, string>): Response {
    if (!p.ImageUrl || !p.SourceLanguage || !p.TargetLanguage) return envelope(400, "MissingParameter", "ImageUrl, SourceLanguage and TargetLanguage are required");
    if (p.ImageUrl.includes("fail")) return envelope(400, "ImageDownloadFailed", "Failed to download the image");
    if (p.Async === "true") {
      const taskId = crypto.randomUUID();
      imageTasks.set(taskId, { params: p, queries: 0 });
      return envelope(200, "success", "Success", { TaskId: taskId });
    }
    return envelope(200, "Success", "success", imageOutput(p));
  }

  function imageOutput(p: Record<string, string>) {
    const fileUrl = p.ImageUrl.includes("nodownload") ? `${base}/files/missing.png` : `${base}/files/result-0.png?Expires=1&Signature=mock`;
    const resultList = [{ Language: p.TargetLanguage, FileUrl: fileUrl }];
    const texts = [{ Value: "源文本", Language: p.SourceLanguage, Valid: true }, { Value: "Translated text", Language: p.TargetLanguage, Valid: true }];
    return {
      UsageMap: { ProcessedImageCount: 1 },
      ResultList: resultList,
      GenFiles: [{ SrcImage: p.ImageUrl, EditInfo: { RepairedUrl: `${base}/files/result-0.png`, TextAreas: [{ Content: "源文本", Texts: texts }] }, ResultList: resultList }],
    };
  }

  /** The live async result: a JSON string inside `Data.Result`, keys starting in lower case. */
  function queryImageTask(task: MockImageTask): Response {
    task.queries++;
    if (task.queries <= state.inProgressPolls) return envelope(200, "success", "Success", { Status: task.queries === 1 ? "QUEUED" : "IN_PROGRESS" });
    // Failure shape as documented; not yet observed on the live service.
    if (task.params.ImageUrl!.includes("unreachable")) {
      return envelope(200, "success", "Success", { Status: "FAILED", ErrorCode: "ImageDownloadFailed", ErrorMessage: "Failed to download the image" });
    }
    const { UsageMap, ...output } = imageOutput(task.params);
    const result = JSON.stringify(output, (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k.charAt(0).toLowerCase() + k.slice(1), v]))
        : value);
    return envelope(200, "success", "Success", { Status: "COMPLETED", Result: result, UsageMap });
  }

  /** True (and one error used up) while `state.queryErrors` asks for transient failures. */
  const takeQueryError = (): boolean => state.queryErrors > 0 && state.queryErrors-- > 0;

  function queryTask(p: Record<string, string>): Response {
    const unavailable = () => envelope(503, "DownstreamUnavailable", "Service temporarily unavailable");
    const imageTask = p.TaskId ? imageTasks.get(p.TaskId) : undefined;
    if (imageTask) return takeQueryError() ? unavailable() : queryImageTask(imageTask);
    const task = p.TaskId ? tasks.get(p.TaskId) : undefined;
    // Mirrors the live gateway: an unknown TaskId is HTTP 200 with Success:false.
    if (!task) return Response.json({ RequestId: crypto.randomUUID(), Code: "InvalidParameter", Message: "Invalid request parameter: invalid taskId", Success: false });
    if (takeQueryError()) return unavailable();
    task.queries++;
    const usage = { SpeechTranslationSeconds: task.capabilities.includes("speech") ? 12.5 : 0, VisualTranslationSeconds: task.capabilities.includes("visual") ? 12.5 : 0 };
    if (task.queries <= state.inProgressPolls) return envelope(200, "Success", "success", { Status: task.queries === 1 ? "QUEUED" : "IN_PROGRESS" });
    if (task.videoUrl.includes("fail")) {
      return envelope(200, "Success", "success", { Status: "failed", UsageMap: usage, Error: { ErrorCode: "VideoDownloadFailed", ErrorMessage: "Failed to download the video", Retryable: false } });
    }
    const result = { duration: 12.5, videoUrl: `${base}/files/video.mp4`, resultUrl: `${base}/files/video.mp4`, ...(task.capabilities.includes("speech") ? { targetAudioUrl: `${base}/files/audio.mp3` } : {}) };
    return envelope(200, "Success", "success", { Status: "COMPLETED", Result: JSON.stringify(result), UsageMap: usage });
  }

  function dispatch(action: string, p: Record<string, string>): Response {
    if (action === "ImageTranslationPro") return imageTranslation(p);
    if (action === "VideoTranslation") {
      if (!p.VideoUrl || !p.Capabilities) return envelope(400, "MissingParameter", "VideoUrl and Capabilities are required");
      const taskId = `task-${crypto.randomUUID()}`;
      tasks.set(taskId, { videoUrl: p.VideoUrl, capabilities: p.Capabilities, queries: 0 });
      return envelope(200, "Success", "success", { TaskId: taskId });
    }
    if (action === "QueryAsyncTaskResult") return queryTask(p);
    return envelope(404, "InvalidAction.NotFound", `Unknown action ${action}`);
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port ?? 4198,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname.startsWith("/files/")) {
        const name = url.pathname.slice("/files/".length);
        if (/^result-\d+\.png$/.test(name)) return new Response(new Uint8Array(solidPng(32, 24, [20, 120, 220])), { headers: { "content-type": "image/png" } });
        if (name === "video.mp4") return new Response(MOCK_MP4, { headers: { "content-type": "video/mp4" } });
        if (name === "audio.mp3") return new Response(MOCK_MP3, { headers: { "content-type": "audio/mpeg" } });
        return new Response("not found", { status: 404 });
      }
      if (url.pathname === "/__mock/requests") {
        if (req.method === "DELETE") requests.length = 0;
        return Response.json(requests);
      }
      if (req.method !== "POST" || url.pathname !== "/") return envelope(404, "NotFound", `No route for ${req.method} ${url.pathname}`);
      const params = Object.fromEntries(new URLSearchParams(await req.text()));
      const action = req.headers.get("x-acs-action") ?? url.searchParams.get("Action") ?? "";
      const authMode = detectAuth(req, url);
      const headers: Record<string, string> = {};
      for (const h of ["x-acs-version", "x-acs-date", "x-acs-signature-nonce", "content-type"]) headers[h] = req.headers.get(h) ?? "";
      const record: MockAidgeRequest = { action, authMode, status: 0, headers, params };
      requests.push(record);
      let res: Response;
      if (authMode === "none" || !authModes.includes(authMode)) res = envelope(401, "InvalidApiKey", "The API key is invalid.");
      else if (!action) res = envelope(400, "MissingParameter", "Action is required");
      else res = dispatch(action, params);
      record.status = res.status;
      // Mirrors the live gateway: the envelope is XML unless the query asks for Format=JSON.
      if (url.searchParams.get("Format") !== "JSON") {
        return new Response(`<?xml version='1.0' encoding='UTF-8'?><${action || "Error"}Response><Code>NeedFormatJson</Code></${action || "Error"}Response>`, { status: res.status, headers: { "content-type": "text/xml;charset=utf-8" } });
      }
      return res;
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  return { server, url: base, requests, tasks, state, stop: () => server.stop(true) };
}

export type MockAidge = ReturnType<typeof startMockAidge>;

if (import.meta.main) {
  const mock = startMockAidge({ port: Number(process.env.MOCK_AIDGE_PORT ?? 4198) });
  console.log(`Mock Aidge at ${mock.url} (key: ${MOCK_AIDGE_GOOD_KEY}; URLs containing "fail" -> errors)`);
}
