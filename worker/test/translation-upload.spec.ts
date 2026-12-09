/**
 * Translation input upload: raw-body upload behind the login gate, and the signed public
 * /shared/ link Aidge downloads from (the only route outside the gate).
 */
import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { login, PASSWORD } from "./helpers.ts";
import { signSharedLink, verifySharedLink } from "../src/lib/shared-link-signing.ts";

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const MP4_HEAD = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d]);

function mp4(total: number): Uint8Array {
  const out = new Uint8Array(total);
  out.set(MP4_HEAD);
  return out;
}

function upload(kind: string, cookie: string | null, bytes: Uint8Array, filename: string, length = bytes.byteLength): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/octet-stream", "content-length": String(length) };
  if (cookie) headers.cookie = cookie;
  return SELF.fetch(`https://example.com/api/translation-uploads/${kind}?filename=${encodeURIComponent(filename)}`, { method: "POST", headers, body: bytes });
}

describe("capabilities", () => {
  it("advertises raw translation upload with the Free-plan video limit", async () => {
    const cookie = await login();
    const caps = await (await SELF.fetch("https://example.com/api/capabilities", { headers: { cookie } })).json() as Record<string, unknown>;
    expect(caps.translationUpload).toBe("raw");
    expect(caps.translationUploadMaxMb).toEqual({ image: 10, video: 100 });
  });
});

describe("POST /api/translation-uploads", () => {
  it("needs the login", async () => {
    const res = await upload("video", null, mp4(2048), "a.mp4");
    expect(res.status).toBe(401);
  });

  it("hosts a video and the signed link downloads it without a login, with range support", async () => {
    const cookie = await login();
    const bytes = mp4(300 * 1024);
    bytes[200_000] = 7;
    const res = await upload("video", cookie, bytes, "clip.mp4");
    expect(res.status).toBe(201);
    const { url, expiresAt } = await res.json() as { url: string; expiresAt: string };
    expect(url).toMatch(/^https:\/\/example\.com\/shared\/[0-9a-f-]{36}\.mp4\?exp=\d+&sig=[0-9a-f]{64}$/);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(71 * 3600 * 1000);

    const got = await SELF.fetch(url); // no cookie: this is what Aidge does
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("video/mp4");
    const body = new Uint8Array(await got.arrayBuffer());
    expect(body.byteLength).toBe(bytes.byteLength);
    expect(body[200_000]).toBe(7);

    const ranged = await SELF.fetch(url, { headers: { range: "bytes=0-11" } });
    expect(ranged.status).toBe(206);
    expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(MP4_HEAD.slice(0, 12));

    const head = await SELF.fetch(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(bytes.byteLength));
  });

  it("hosts a PNG image", async () => {
    const cookie = await login();
    const res = await upload("image", cookie, PNG, "pic.png");
    expect(res.status).toBe(201);
    const { url } = await res.json() as { url: string };
    expect(url).toMatch(/\.png\?/);
    const got = await SELF.fetch(url);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG);
  });

  it("rejects wrong content and leaves nothing in R2", async () => {
    const cookie = await login();
    const before = (await env.MEDIA.list({ prefix: "assets/translation-inputs/" })).objects.length;
    expect((await upload("video", cookie, new Uint8Array(64 * 1024), "fake.mp4")).status).toBe(400);
    expect((await upload("video", cookie, mp4(4096), "clip.avi")).status).toBe(400);
    expect((await upload("image", cookie, new Uint8Array(4096), "pic.png")).status).toBe(400);
    expect((await upload("audio", cookie, PNG, "x.png")).status).toBe(404);
    const after = (await env.MEDIA.list({ prefix: "assets/translation-inputs/" })).objects.length;
    expect(after).toBe(before);
  });

  it("refuses sizes over this deployment's limit before reading the body", async () => {
    const cookie = await login();
    const res = await upload("video", cookie, mp4(2048), "big.mp4", 101 * 1024 * 1024);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toContain("100MB");
    expect((await upload("image", cookie, PNG, "big.png", 11 * 1024 * 1024)).status).toBe(413);
  });
});

describe("GET /shared (public signed link)", () => {
  it("answers 404 for tampered, expired, unsigned and unknown links alike", async () => {
    const cookie = await login();
    const { url } = await (await upload("video", cookie, mp4(4096), "clip.mp4")).json() as { url: string };
    const u = new URL(url);
    const name = u.pathname.slice("/shared/".length);

    const flipped = `${u.origin}${u.pathname}?exp=${u.searchParams.get("exp")}&sig=${"0".repeat(64)}`;
    const otherExp = `${u.origin}${u.pathname}?exp=${Number(u.searchParams.get("exp")) + 1000}&sig=${u.searchParams.get("sig")}`;
    const unsigned = `${u.origin}${u.pathname}`;
    const otherName = `${u.origin}/shared/${crypto.randomUUID()}.mp4?${u.searchParams}`;
    for (const bad of [flipped, otherExp, unsigned, otherName]) expect((await SELF.fetch(bad)).status).toBe(404);

    const expired = await signSharedLink(u.origin, PASSWORD, name, Date.now() - 73 * 3600 * 1000);
    expect((await SELF.fetch(expired.url)).status).toBe(404);
    expect((await SELF.fetch(url, { method: "POST" })).status).toBe(405);
  });

  it("does not serve anything but translation inputs, and a signature does not cross names or passwords", async () => {
    const name = `${crypto.randomUUID()}.mp4`;
    await env.MEDIA.put(`assets/projects/p/${name}`, "secret");
    const link = await signSharedLink("https://example.com", PASSWORD, name);
    expect((await SELF.fetch(link.url)).status).toBe(404); // nothing stored under translation-inputs/
    const wrong = await signSharedLink("https://example.com", "another-password", name);
    expect(await verifySharedLink(PASSWORD, name, new URL(wrong.url).searchParams.get("exp"), new URL(wrong.url).searchParams.get("sig"))).toBe(false);
    expect((await SELF.fetch("https://example.com/shared/..%2Fprojects%2Fp%2Fx.mp4?exp=1&sig=2")).status).toBe(404);
  });

  it("is still protected from non-shared paths: / and /api keep the gate", async () => {
    expect((await SELF.fetch("https://example.com/api/capabilities")).status).toBe(401);
    expect((await SELF.fetch("https://example.com/files/translations/x.png")).status).toBe(401);
  });
});
