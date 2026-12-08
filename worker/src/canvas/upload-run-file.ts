/**
 * POST /canvas/local/upload: a run file from R2 -> Model Studio temporary storage (oss://).
 * Ports the Bun uploadFile multipart shape, but the file part streams straight from the R2
 * object body (never buffered): prelude fields + object stream + closing boundary, with the
 * exact content-length known from the object size. The API key only goes to getPolicy.
 */
import { HttpError } from "../lib/http.ts";
import { requireFileName, requireRunId } from "../../../src/server/canvas-names.ts";
import { fetchPolicy, type UploadPolicy } from "../../../src/server/upload-policy.ts";
import { modelStudioAuth, type WorkerContext } from "../context.ts";
import { findRunObject, MEDIA_RE, mimeOf } from "./run-keys.ts";
import { requireCanvasAuth } from "./proxy-model-studio.ts";

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const UPLOAD_TIMEOUT_MS = 300_000;

/** Concatenates byte chunks and streams pull-by-pull, so backpressure reaches the R2 body. */
function concatParts(parts: (Uint8Array | ReadableStream<Uint8Array>)[]): ReadableStream<Uint8Array> {
  let i = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (i < parts.length) {
        const part = parts[i]!;
        if (part instanceof Uint8Array) {
          i++;
          if (part.byteLength) { controller.enqueue(part); return; }
          continue;
        }
        reader ??= part.getReader();
        const r = await reader.read();
        if (r.done) { i++; reader = null; continue; }
        controller.enqueue(r.value);
        return;
      }
      controller.close();
    },
  });
}

/** OSS PostObject multipart with the file last; returns the oss:// URL bound to the policy's model. */
async function uploadObject(policy: UploadPolicy, filename: string, obj: R2ObjectBody, stop: AbortSignal): Promise<string> {
  const key = `${policy.upload_dir}/${filename}`;
  const boundary = `----aigc${crypto.randomUUID().replace(/-/g, "")}`;
  const fields: [string, string][] = [
    ["OSSAccessKeyId", policy.oss_access_key_id],
    ["Signature", policy.signature],
    ["policy", policy.policy],
    ["x-oss-object-acl", policy.x_oss_object_acl],
    ["x-oss-forbid-overwrite", policy.x_oss_forbid_overwrite],
    ["key", key],
    ["success_action_status", "200"],
  ];
  let prelude = "";
  for (const [name, value] of fields) {
    prelude += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  }
  prelude += `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimeOf(filename)}\r\n\r\n`;
  const enc = new TextEncoder();
  const head = enc.encode(prelude);
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const res = await fetch(policy.upload_host, {
    method: "POST",
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(head.byteLength + obj.size + tail.byteLength),
    },
    body: concatParts([head, obj.body, tail]),
    signal: AbortSignal.any([AbortSignal.timeout(UPLOAD_TIMEOUT_MS), stop]),
  });
  if (!res.ok) throw new Error(`Temporary upload failed with HTTP ${res.status}`);
  return `oss://${key}`;
}

/** POST /canvas/local/upload `{run, file, model}` -> `{url: "oss://..."}` (valid ~48h, bound to the model). */
export async function uploadToTemporaryStorage(ctx: WorkerContext, body: Record<string, unknown>): Promise<{ url: string }> {
  const run = requireRunId(body.run);
  const file = requireFileName(body.file, "file", MEDIA_RE);
  if (typeof body.model !== "string" || !MODEL_RE.test(body.model)) throw new HttpError(400, "'model' must be a model id");
  const obj = await findRunObject(ctx.media, run, file);
  if (!obj) throw new HttpError(404, "File not found in this run");
  try {
    const creds = requireCanvasAuth(ctx);
    const stop = new AbortController().signal;
    const policy = await fetchPolicy(creds.endpoint, creds.apiKey, body.model, stop);
    return { url: await uploadObject(policy, file, obj, stop) };
  } catch (err) {
    // Release the R2 stream when the upload never consumed it (creds/policy failures).
    try { await obj.body.cancel(); } catch { /* already consumed by the upload fetch */ }
    if (err instanceof HttpError) throw err;
    const key = modelStudioAuth(ctx)?.apiKey ?? "";
    const message = (err as Error).message;
    throw new HttpError(502, key ? message.split(key).join("***") : message);
  }
}
