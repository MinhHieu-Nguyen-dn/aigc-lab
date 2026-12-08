/**
 * Streams a snapshotted run file into DashScope temporary storage (oss://). The multipart
 * body is assembled as a stream so a 100MB video reference never fills the 128MB isolate.
 * The policy request carries the key; the OSS upload itself never does.
 */
import { fetchPolicy, type UploadPolicy } from "../../../src/server/upload-policy.ts";
import type { WorkerContext } from "../context.ts";
import type { ModelStudioAuth } from "../context.ts";
import type { SnapshotRef } from "./snapshot.ts";

const UPLOAD_TIMEOUT_MS = 300_000;

export async function uploadSnapshotToOss(ctx: WorkerContext, auth: ModelStudioAuth, apiModel: string, source: SnapshotRef, filename: string, prefetched?: UploadPolicy): Promise<string> {
  // One policy covers every ref of a submit (same model, unique keys under upload_dir).
  const policy = prefetched ?? await fetchPolicy(auth.endpoint, auth.apiKey, apiModel, AbortSignal.timeout(30_000));
  const obj = await ctx.media.get(source.key);
  if (!obj) throw new Error("Reference file expired before the model ran");
  const mime = obj.httpMetadata?.contentType ?? "application/octet-stream";
  const key = `${policy.upload_dir}/${filename}`;
  const boundary = "----aigc" + crypto.randomUUID().replace(/-/g, "");
  const fields: [string, string][] = [
    ["OSSAccessKeyId", policy.oss_access_key_id],
    ["Signature", policy.signature],
    ["policy", policy.policy],
    ["x-oss-object-acl", policy.x_oss_object_acl],
    ["x-oss-forbid-overwrite", policy.x_oss_forbid_overwrite],
    ["key", key],
    ["success_action_status", "200"],
  ];
  let head = "";
  for (const [name, value] of fields) head += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  head += `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`;
  const tail = `\r\n--${boundary}--\r\n`;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(enc.encode(head));
      const reader = obj.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        controller.enqueue(value);
      }
      controller.enqueue(enc.encode(tail));
      controller.close();
    },
  });
  const headBytes = enc.encode(head).byteLength;
  const tailBytes = enc.encode(tail).byteLength;
  const total = headBytes + obj.size + tailBytes;
  const fixed = new FixedLengthStream(total);
  const piped = body.pipeTo(fixed.writable);
  const res = await fetch(policy.upload_host, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "content-length": String(total) },
    body: fixed.readable,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  await piped.catch(() => undefined);
  if (!res.ok) throw new Error(`Temporary upload failed with HTTP ${res.status}`);
  return `oss://${key}`;
}
