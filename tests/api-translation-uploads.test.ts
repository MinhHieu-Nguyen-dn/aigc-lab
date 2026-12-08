/** API tests: translation input uploads against a local fake S3 (never real R2, never paid calls). */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAidgeHarness, saveAidgeKey, waitForTranslation, type AidgeHarness } from "./helpers/aidge-test-helpers.ts";
import { startFakeS3 } from "./helpers/fake-s3-server.ts";
import { pngBytes } from "./helpers/test-harness.ts";

const SECRET = "test-secret-never-echoed";
let h: AidgeHarness;
let s3: ReturnType<typeof startFakeS3>;
const credsPath = () => join(h.imagesDir, "r2-credentials.json");
const writeCreds = (text = JSON.stringify({ endpoint: s3.url, bucket: "media", accessKeyId: "test-key-id", secretAccessKey: SECRET })) =>
  writeFileSync(credsPath(), text, { mode: 0o644 });

beforeAll(async () => {
  h = await createAidgeHarness();
  s3 = startFakeS3();
});
afterAll(async () => {
  await h.close();
  s3.stop();
});
beforeEach(() => {
  writeCreds();
  s3.objects.clear();
  Object.assign(s3.state, { refuse: false, requests: 0 });
});

async function upload(kind: string, filename: string, bytes: Uint8Array, headers?: Record<string, string>) {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], filename));
  const res = await fetch(`${h.app.url}/api/translation-uploads/${kind}`, { method: "POST", body: form, headers });
  const text = await res.text();
  expect(text).not.toContain(SECRET);
  return { status: res.status, data: JSON.parse(text) };
}

/** MP4 header followed by non-repeating bytes, large enough to exercise multipart upload when asked. */
function mp4Bytes(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 4096) bytes[i] = (i / 4096) % 251;
  bytes.set([0, 0, 0, 24, ...Buffer.from("ftypisom")]);
  return bytes;
}

describe("translation input upload", () => {
  test("capability follows the presence of the R2 credentials file", async () => {
    expect((await h.api("GET", "/api/capabilities")).data.translationUpload).toBe(true);
    rmSync(credsPath());
    expect((await h.api("GET", "/api/capabilities")).data.translationUpload).toBe(false);
    const res = await upload("image", "a.png", pngBytes());
    expect(res.status).toBe(400);
    expect(res.data.error).toContain("not set up");
  });

  test("image: stored under a random name, returns a 72h signed link that a translation accepts", async () => {
    const bytes = pngBytes();
    const res = await upload("image", "my holiday photo.jpg", bytes);
    expect(res.status).toBe(201);
    const link = new URL(res.data.url);
    expect(link.pathname).toMatch(/^\/media\/assets\/translation-inputs\/[0-9a-f-]{36}\.png$/);
    expect(link.searchParams.get("X-Amz-Expires")).toBe("259200");
    expect(link.searchParams.get("X-Amz-Signature")).toBeTruthy();
    expect(link.searchParams.has("X-Amz-Security-Token")).toBe(false);
    expect(Date.parse(res.data.expiresAt) - Date.now()).toBeGreaterThan(71 * 3600 * 1000);
    expect(s3.objects.get(link.pathname)).toEqual({ bytes, contentType: "image/png" });
    expect(new Uint8Array(await (await fetch(res.data.url)).arrayBuffer())).toEqual(bytes);
    expect(statSync(credsPath()).mode & 0o777).toBe(0o600);

    await saveAidgeKey(h);
    const job = await h.api("POST", "/api/translations/image", { imageUrl: res.data.url, sourceLanguage: "zh", targetLanguage: "en" });
    expect(job.status).toBe(202);
    expect(job.data.request.params.ImageUrl).toBe(res.data.url);
    expect((await waitForTranslation(h, job.data.id)).status).toBe("done");
  });

  test("video: a large file arrives intact", async () => {
    const bytes = mp4Bytes(12 * 1024 * 1024);
    const res = await upload("video", "clip.MP4", bytes);
    expect(res.status).toBe(201);
    const stored = s3.objects.get(new URL(res.data.url).pathname)!;
    expect(stored.contentType).toBe("video/mp4");
    expect(Buffer.from(stored.bytes).equals(Buffer.from(bytes))).toBe(true);
  });

  test("rejects wrong types and sizes before anything leaves the machine", async () => {
    const gif = new Uint8Array([...Buffer.from("GIF89a"), 1, 0, 1, 0, 0, 0]);
    const tooWide = pngBytes(4001, 2);
    const cases: [string, string, Uint8Array, number, string][] = [
      ["image", "a.gif", gif, 400, "PNG, JPEG, BMP or WEBP"],
      ["image", "a.png", new TextEncoder().encode("not an image"), 400, "PNG, JPEG, BMP or WEBP"],
      ["image", "wide.png", tooWide, 400, "4000px"],
      ["image", "big.png", new Uint8Array(10 * 1024 * 1024 + 1), 413, "10MB"],
      ["image", "huge.png", new Uint8Array(12 * 1024 * 1024), 413, "10MB"],
      ["image", "empty.png", new Uint8Array(0), 400, "empty"],
      ["video", "clip.webm", mp4Bytes(), 400, "MP4 or MOV"],
      ["video", "clip.mp4", pngBytes(), 400, "MP4 or MOV"],
      ["audio", "a.mp3", mp4Bytes(), 404, "Not found"],
    ];
    for (const [kind, name, bytes, status, message] of cases) {
      const res = await upload(kind, name, bytes);
      expect([name, res.status]).toEqual([name, status]);
      expect(res.data.error).toContain(message);
    }
    expect(s3.state.requests).toBe(0);
  });

  test("refuses while a shell session token would be copied into the link", async () => {
    process.env.AWS_SESSION_TOKEN = "shell-token";
    try {
      const res = await upload("image", "a.png", pngBytes());
      expect(res.status).toBe(409);
      expect(res.data.error).toContain("AWS_SESSION_TOKEN");
      expect(s3.state.requests).toBe(0);
    } finally {
      delete process.env.AWS_SESSION_TOKEN;
    }
  });

  test("reports a broken credentials file or a refusing bucket without leaking values", async () => {
    writeCreds(`{"secretAccessKey": "${SECRET}"`);
    expect((await upload("image", "a.png", pngBytes())).data.error).toBe("r2-credentials.json is unreadable or not valid JSON");
    writeCreds(JSON.stringify({ endpoint: s3.url, secretAccessKey: SECRET }));
    expect((await upload("image", "a.png", pngBytes())).data.error).toBe("r2-credentials.json is missing: bucket, accessKeyId");
    writeCreds();
    s3.state.refuse = true;
    const res = await upload("image", "a.png", pngBytes());
    expect(res.status).toBe(502);
    expect(res.data.error).toContain("AccessDenied");
  });

  test("another site cannot post a file", async () => {
    const res = await upload("image", "a.png", pngBytes(), { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(s3.state.requests).toBe(0);
  });
});
