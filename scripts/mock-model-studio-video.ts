/**
 * Video part of the mock Model Studio, mounted by mock-model-studio.ts.
 *
 *  POST /api/v1/services/aigc/video-generation/video-synthesis
 *    - wrong key -> 401; missing `X-DashScope-Async: enable` -> 403 (like the real API)
 *    - missing model / input.prompt, malformed media -> 400 InvalidParameter
 *    - `oss://` media without `X-DashScope-OssResourceResolve: enable`, or never uploaded -> 400
 *    - each status queued in `submitFailures` answers one valid create (429 throttling, 5xx server errors)
 *    - model containing "missing" -> 400 Model.NotFound; containing "fail" (but not "vfail") -> 400 InvalidParameter
 *    - otherwise -> 200 {output:{task_id, task_status:"PENDING"}, request_id}
 *  GET /api/v1/tasks/{id}: PENDING -> RUNNING -> SUCCEEDED on the `succeedAfterPolls`-th query
 *    ("vfail" models end FAILED); unknown ids -> UNKNOWN; `hold = true` freezes every task at RUNNING.
 *  GET /api/v1/uploads?action=getPolicy&model= -> policy whose upload_host is POST /__oss on this mock.
 *  GET /videos/{taskId}.mp4 -> a tiny valid MP4 (ftyp + mdat).
 */

export const MOCK_VIDEO_SYNTHESIS_PATH = "/api/v1/services/aigc/video-generation/video-synthesis";

export interface MockVideoRequestRecord {
  status: number;
  model?: string;
  async: boolean;
  ossResolve: boolean;
  prompt?: string;
  negativePrompt?: string;
  media: { type: string; url: string; ref_name?: string }[];
  parameters?: Record<string, unknown>;
}

export interface MockUploadRecord {
  model: string;
  key: string;
  filename: string;
  bytes: number;
}

interface MockVideoTask {
  id: string;
  model: string;
  parameters: Record<string, unknown>;
  polls: number;
  submitTime: string;
}

export interface MockVideoState {
  videoRequests: MockVideoRequestRecord[];
  uploads: MockUploadRecord[];
  /** Number of task queries after which a task is terminal (default 2). */
  succeedAfterPolls: number;
  /** When true, every task stays RUNNING (to test resume after restart). */
  hold: boolean;
  tasks: Map<string, MockVideoTask>;
  /** Upload policies handed out: upload_dir -> model. */
  policies: Map<string, string>;
  /** HTTP statuses (429/5xx) returned, in order, to the next valid create requests. */
  submitFailures: number[];
}

export function createMockVideoState(): MockVideoState {
  return { videoRequests: [], uploads: [], succeedAfterPolls: 2, hold: false, tasks: new Map(), policies: new Map(), submitFailures: [] };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const errorJson = (status: number, code: string, message: string) => Response.json({ code, message, request_id: crypto.randomUUID() }, { status });
const stamp = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

/** Smallest file that passes an `ftyp` sniff: ftyp(isom) box + empty mdat box. */
export function tinyMp4(): Uint8Array<ArrayBuffer> {
  const ftyp = [0, 0, 0, 0x18, ..."ftypisom".split("").map((c) => c.charCodeAt(0)), 0, 0, 2, 0, ..."isommp41".split("").map((c) => c.charCodeAt(0))];
  const mdat = [0, 0, 0, 8, ..."mdat".split("").map((c) => c.charCodeAt(0))];
  return new Uint8Array([...ftyp, ...mdat]);
}

function validateMedia(media: unknown, state: MockVideoState, ossResolve: boolean): string | null {
  if (media === undefined) return null;
  if (!Array.isArray(media)) return "input.media must be an array";
  for (const item of media) {
    if (!isRecord(item) || typeof item.type !== "string" || typeof item.url !== "string") return "Each media item needs type and url";
    if (item.url.startsWith("oss://")) {
      if (!ossResolve) return "oss:// URLs require the X-DashScope-OssResourceResolve header";
      if (!state.uploads.some((u) => `oss://${u.key}` === item.url)) return `Unknown uploaded file ${item.url}`;
    } else if (!/^(data:(image|video|audio)\/|https?:)/.test(item.url)) return `Invalid media url for ${item.type}`;
  }
  return null;
}

async function createTask(req: Request, state: MockVideoState, goodKey: string): Promise<Response> {
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const input = isRecord(body) && isRecord(body.input) ? body.input : {};
  const record: MockVideoRequestRecord = {
    status: 0,
    model: isRecord(body) && typeof body.model === "string" ? body.model : undefined,
    async: req.headers.get("x-dashscope-async") === "enable",
    ossResolve: req.headers.get("x-dashscope-ossresourceresolve") === "enable",
    prompt: typeof input.prompt === "string" ? input.prompt : undefined,
    negativePrompt: typeof input.negative_prompt === "string" ? input.negative_prompt : undefined,
    media: Array.isArray(input.media) ? input.media.filter(isRecord).map((m) => ({ type: String(m.type), url: String(m.url), ...(m.ref_name ? { ref_name: String(m.ref_name) } : {}) })) : [],
    parameters: isRecord(body) && isRecord(body.parameters) ? body.parameters : undefined,
  };
  state.videoRequests.push(record);
  const finish = (res: Response) => ((record.status = res.status), res);
  if (req.headers.get("authorization") !== `Bearer ${goodKey}`) return finish(errorJson(401, "InvalidApiKey", "Invalid API-key provided."));
  if (!record.async) return finish(errorJson(403, "AccessDenied", "current user api does not support synchronous calls"));
  if (!record.model) return finish(errorJson(400, "InvalidParameter", "Field 'model' is required"));
  if (!record.prompt) return finish(errorJson(400, "InvalidParameter", "Field 'input.prompt' is required"));
  const mediaError = validateMedia(input.media, state, record.ossResolve);
  if (mediaError) return finish(errorJson(400, "InvalidParameter", mediaError));
  const failure = state.submitFailures.shift();
  if (failure === 429) return finish(errorJson(429, "Throttling.RateQuota", "Requests rate limit exceeded."));
  if (failure) return finish(errorJson(failure, "InternalError", "Service unavailable."));
  if (record.model.includes("missing")) return finish(errorJson(400, "Model.NotFound", "Model not exist."));
  if (record.model.includes("fail") && !record.model.includes("vfail")) return finish(errorJson(400, "InvalidParameter", `Model not supported: ${record.model}`));
  const task: MockVideoTask = { id: crypto.randomUUID(), model: record.model, parameters: record.parameters ?? {}, polls: 0, submitTime: stamp(new Date()) };
  state.tasks.set(task.id, task);
  return finish(Response.json({ output: { task_id: task.id, task_status: "PENDING" }, request_id: crypto.randomUUID() }));
}

function queryTask(id: string, state: MockVideoState, base: string): Response {
  const task = state.tasks.get(id);
  const requestId = crypto.randomUUID();
  if (!task) return Response.json({ output: { task_id: id, task_status: "UNKNOWN" }, request_id: requestId });
  if (state.hold) return Response.json({ output: { task_id: id, task_status: "RUNNING", submit_time: task.submitTime }, request_id: requestId });
  task.polls++;
  if (task.polls < state.succeedAfterPolls) {
    return Response.json({ output: { task_id: id, task_status: task.polls === 1 ? "PENDING" : "RUNNING", submit_time: task.submitTime }, request_id: requestId });
  }
  const times = { submit_time: task.submitTime, end_time: stamp(new Date()) };
  if (task.model.includes("vfail")) {
    return Response.json({ output: { task_id: id, task_status: "FAILED", code: "InternalError.Algo", message: "Video generation failed", ...times }, request_id: requestId });
  }
  const seconds = typeof task.parameters.duration === "number" ? task.parameters.duration : 5;
  return Response.json({
    output: { task_id: id, task_status: "SUCCEEDED", video_url: `${base}/videos/${id}.mp4?Expires=1&Signature=secret`, ...times },
    usage: { served_model: task.model, video_count: 1, duration: seconds, output_video_duration: seconds },
    request_id: requestId,
  });
}

async function receiveUpload(req: Request, state: MockVideoState): Promise<Response> {
  const form = await req.formData().catch(() => null);
  const key = form?.get("key");
  const file = form?.get("file");
  const required = ["OSSAccessKeyId", "Signature", "policy", "x-oss-object-acl", "x-oss-forbid-overwrite", "success_action_status"];
  if (!form || typeof key !== "string" || !(file instanceof Blob) || required.some((f) => typeof form.get(f) !== "string")) {
    return new Response("<Error><Code>InvalidArgument</Code></Error>", { status: 400 });
  }
  const dir = key.slice(0, key.lastIndexOf("/"));
  const model = state.policies.get(dir);
  if (!model) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
  state.uploads.push({ model, key, filename: file instanceof File ? file.name : "", bytes: file.size });
  return new Response(null, { status: 200 });
}

/** Handles video routes; returns null for anything else so the image mock can answer. */
export async function handleVideoMock(req: Request, url: URL, state: MockVideoState, base: string, goodKey: string): Promise<Response | null> {
  if (req.method === "POST" && url.pathname === MOCK_VIDEO_SYNTHESIS_PATH) return createTask(req, state, goodKey);
  const taskMatch = /^\/api\/v1\/tasks\/([^/]+)$/.exec(url.pathname);
  if (req.method === "GET" && taskMatch) {
    if (req.headers.get("authorization") !== `Bearer ${goodKey}`) return errorJson(401, "InvalidApiKey", "Invalid API-key provided.");
    return queryTask(decodeURIComponent(taskMatch[1]!), state, base);
  }
  if (req.method === "GET" && url.pathname === "/api/v1/uploads" && url.searchParams.get("action") === "getPolicy") {
    if (req.headers.get("authorization") !== `Bearer ${goodKey}`) return errorJson(401, "InvalidApiKey", "Invalid API-key provided.");
    const model = url.searchParams.get("model") ?? "";
    if (!model) return errorJson(400, "InvalidParameter", "model is required");
    const uploadDir = `dashscope-instant/mock/${crypto.randomUUID()}`;
    state.policies.set(uploadDir, model);
    return Response.json({
      request_id: crypto.randomUUID(),
      data: {
        policy: "bW9jay1wb2xpY3k=", signature: "mock-signature", upload_dir: uploadDir, upload_host: `${base}/__oss`,
        expire_in_seconds: 300, max_file_size_mb: 100, capacity_limit_mb: 999999999, oss_access_key_id: "MOCKAK",
        x_oss_object_acl: "private", x_oss_forbid_overwrite: "true",
      },
    });
  }
  if (req.method === "POST" && url.pathname === "/__oss") return receiveUpload(req, state);
  const video = /^\/videos\/([^/]+)\.mp4$/.exec(url.pathname);
  if (req.method === "GET" && video) {
    if (!state.tasks.has(decodeURIComponent(video[1]!))) return new Response("gone", { status: 404 });
    return new Response(tinyMp4(), { headers: { "content-type": "video/mp4" } });
  }
  return null;
}
