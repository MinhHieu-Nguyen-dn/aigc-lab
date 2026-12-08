/**
 * Reference uploads: the raw-body streaming path (Workers UI) and multipart compat.
 * Large video refs stream into R2 with a known length; magic bytes gate the first chunks.
 */
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api, login } from "./helpers.ts";

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const MP4_HEAD = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d]);

async function makeTask(cookie: string, kind: "image" | "video"): Promise<{ pid: string; tid: string }> {
  const project = await (await api("POST", "/api/projects", cookie, { name: "Uploads" })).json() as { id: string };
  const task = await (await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "T", kind })).json() as { id: string };
  return { pid: project.id, tid: task.id };
}

function rawUpload(tid: string, cookie: string, bytes: Uint8Array | ReadableStream<Uint8Array>, filename: string, opts: { role?: string; length?: number; type?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = { cookie, "content-type": opts.type ?? "application/octet-stream" };
  if (opts.length !== undefined) headers["content-length"] = String(opts.length);
  else if (bytes instanceof Uint8Array) headers["content-length"] = String(bytes.byteLength);
  const q = new URLSearchParams({ filename, ...(opts.role ? { role: opts.role } : {}) });
  return SELF.fetch(`https://example.com/api/tasks/${tid}/refs?${q}`, { method: "POST", headers, body: bytes as BodyInit });
}

describe("raw-body streaming upload", () => {
  it("streams a multi-chunk 12 MB video ref into R2 without buffering it whole", async () => {
    const cookie = await login();
    const { pid, tid } = await makeTask(cookie, "video");
    const TOTAL = 12 * 1024 * 1024;
    const CHUNK = 1024 * 1024;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(MP4_HEAD);
        let sent = MP4_HEAD.byteLength;
        while (sent < TOTAL) {
          const n = Math.min(CHUNK, TOTAL - sent);
          c.enqueue(new Uint8Array(n));
          sent += n;
        }
        c.close();
      },
    });
    const res = await rawUpload(tid, cookie, body, "clip.mp4", { length: TOTAL, type: "video/mp4" });
    expect(res.status).toBe(201);
    const ref = await res.json() as { id: string; bytes: number; media: string; url: string };
    expect(ref.bytes).toBe(TOTAL);
    expect(ref.media).toBe("video");
    const obj = await env.MEDIA.head(`assets/projects/${pid}/tasks/${tid}/refs/${ref.id}.mp4`);
    expect(obj!.size).toBe(TOTAL);
    const file = await SELF.fetch(`https://example.com${ref.url}`, { headers: { cookie } });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("video/mp4");
    await file.arrayBuffer();
  });

  it("rejects bad magic bytes from the first chunks and leaves no R2 orphan", async () => {
    const cookie = await login();
    const { pid, tid } = await makeTask(cookie, "video");
    const junk = new Uint8Array(128 * 1024); // not an MP4
    const res = await rawUpload(tid, cookie, junk, "fake.mp4", { type: "video/mp4" });
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toContain("not a valid MP4");
    const listed = await env.MEDIA.list({ prefix: `assets/projects/${pid}/tasks/${tid}/refs/` });
    expect(listed.objects.length).toBe(0);
    const refs = await (await api("GET", `/api/tasks/${tid}`, cookie)).json() as { refs: unknown[] };
    expect(refs.refs.length).toBe(0);
  });

  it("refuses declared sizes over the 100 MB cap before reading the body", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "video");
    const res = await rawUpload(tid, cookie, MP4_HEAD, "big.mp4", { length: 101 * 1024 * 1024, type: "video/mp4" });
    expect(res.status).toBe(413);
  });

  it("requires a content-length for raw uploads", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "video");
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(MP4_HEAD); c.close(); } });
    const res = await rawUpload(tid, cookie, stream, "nolen.mp4", { type: "video/mp4" });
    expect(res.status).toBe(411);
  });

  it("buffers small images once and applies the 7 MB send limit up front", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "video");
    const ok = await rawUpload(tid, cookie, PNG, "frame.png", { role: "first_frame", type: "image/png" });
    expect(ok.status).toBe(201);
    const again = await rawUpload(tid, cookie, PNG, "frame2.png", { role: "first_frame", type: "image/png" });
    expect(again.status).toBe(201);
    const task = await (await api("GET", `/api/tasks/${tid}`, cookie)).json() as { refs: { role: string; filename: string }[] };
    expect(task.refs.filter((r) => r.role === "first_frame").length).toBe(1);
    expect(task.refs.find((r) => r.role === "first_frame")!.filename).toBe("frame2.png");

    const big = await rawUpload(tid, cookie, PNG, "huge.png", { length: 8 * 1024 * 1024, type: "image/png" });
    expect(big.status).toBe(400);
    expect((await big.json() as { error: string }).error).toContain("7 MB");
  });

  it("keeps the multipart shape working for compat", async () => {
    const cookie = await login();
    const { tid } = await makeTask(cookie, "video");
    const form = new FormData();
    form.set("file", new File([MP4_HEAD], "small.mp4", { type: "video/mp4" }));
    form.set("role", "ref");
    const res = await SELF.fetch(`https://example.com/api/tasks/${tid}/refs`, { method: "POST", headers: { cookie }, body: form });
    expect(res.status).toBe(201);
    const ref = await res.json() as { bytes: number; media: string };
    expect(ref.bytes).toBe(MP4_HEAD.byteLength);
    expect(ref.media).toBe("video");
  });
});
