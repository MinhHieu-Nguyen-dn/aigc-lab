/** Unit tests: video mode detection, per-family payloads, eligibility, catalog/params validation, media sniffing, cost. */
import { describe, expect, test } from "bun:test";
import { HttpError } from "../src/server/http-utils.ts";
import { compileVideoPrompt } from "../src/server/prompt-compiler.ts";
import { avMagicMatches, classifyUpload } from "../src/server/ref-media-validation.ts";
import { DEFAULT_VIDEO_CATALOG } from "../src/server/video-catalog-defaults.ts";
import { validateVideoCatalog, type VideoCatalogModel } from "../src/server/video-catalog-store.ts";
import { estimateVideoCost, outputSeconds } from "../src/server/video-cost-estimate.ts";
import { detectVideoMode, type RefRole } from "../src/server/video-mode-detection.ts";
import { DEFAULT_VIDEO_PARAMS, mergeVideoParams, parseStoredVideoParams } from "../src/server/video-params-validation.ts";
import { planVideoModel, type VideoGenerationInputs, type VideoInputRef } from "../src/server/video-payload-builder.ts";
import { policyOrigins } from "../src/server/video-media-uploader.ts";
import { videoSynthesisUrl, videoTaskUrl } from "../src/server/video-task-client.ts";

const model = (key: string): VideoCatalogModel => DEFAULT_VIDEO_CATALOG.models.find((m) => m.key === key)!;
const ref = (id: string, order: number, media: VideoInputRef["media"], role: RefRole = "ref"): VideoInputRef => ({ id, order, filename: `${id}.bin`, bytes: 100, media, role });
const inputs = (over: Partial<VideoGenerationInputs> = {}): VideoGenerationInputs => ({
  prompt: "a cat", negativePrompt: "", seed: null, promptExtend: false, videoParams: { ...DEFAULT_VIDEO_PARAMS }, mode: "t2v", refs: [], ...over,
});
const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return err instanceof HttpError ? err.status : -1;
  }
  return 0;
};

describe("mode detection", () => {
  test("picks t2v / r2v / i2v / kf2v from ref roles", () => {
    expect(detectVideoMode([])).toBe("t2v");
    expect(detectVideoMode([{ role: "ref" }, { role: "ref" }])).toBe("r2v");
    expect(detectVideoMode([{ role: "first_frame" }])).toBe("i2v");
    expect(detectVideoMode([{ role: "last_frame" }, { role: "first_frame" }])).toBe("kf2v");
  });
  test("a last frame alone is i2v (the planner gates it per model); frames mixed with references are 400", () => {
    expect(detectVideoMode([{ role: "last_frame" }])).toBe("i2v");
    expect(() => detectVideoMode([{ role: "first_frame" }, { role: "ref" }])).toThrow("Use either first/last frames or @references, not both");
  });
  test("task type edit / extend needs reference videos", () => {
    const vid = { role: "ref" as const, media: "video" as const };
    const img = { role: "ref" as const, media: "image" as const };
    expect(detectVideoMode([vid, img], "edit")).toBe("edit");
    expect(status(() => detectVideoMode([img], "edit"))).toBe(400);
    expect(status(() => detectVideoMode([{ role: "first_frame" }, vid], "edit"))).toBe(400);
    expect(detectVideoMode([vid], "extend")).toBe("extend");
    expect(detectVideoMode([vid, vid], "extend")).toBe("extend");
    expect(status(() => detectVideoMode([vid, vid, vid], "extend"))).toBe(400);
    expect(status(() => detectVideoMode([vid, img], "extend"))).toBe(400);
    expect(detectVideoMode([vid], "auto")).toBe("r2v");
  });
});

describe("video prompt compilation", () => {
  const refs = [ref("a", 1, "image"), ref("b", 2, "video"), ref("c", 3, "image"), ref("d", 4, "audio")];
  test("numbers chips per media type with the model template", () => {
    const text = compileVideoPrompt("{{ref:c}} {{ref:b}} {{ref:a}} {{ref:d}}", refs, { image: "Image {n}", video: "Video {n}", audio: "Audio {n}" });
    expect(text).toBe("Image 2 Video 1 Image 1 Audio 1");
    expect(compileVideoPrompt("{{ref:c}}", refs)).toBe("image 2");
  });
  test("chips pointing at frames or deleted refs are 400", () => {
    expect(status(() => compileVideoPrompt("{{ref:f}}", [ref("f", 1, "image", "first_frame")]))).toBe(400);
    expect(status(() => compileVideoPrompt("{{ref:zz}}", refs))).toBe(400);
  });
});

describe("payloads per family", () => {
  test("wan r2v: reference_* media in ref order, ratio/duration/audio/prompt_extend/watermark, negative prompt omitted", () => {
    const refs = [ref("a", 1, "image"), ref("v", 2, "video"), ref("s", 3, "audio")];
    const plan = planVideoModel(model("wan3.0-video"), inputs({ mode: "r2v", refs, prompt: "{{ref:a}} dances to {{ref:s}}", negativePrompt: "blur", seed: 7, promptExtend: true }));
    expect(plan.ok).toBe(true);
    expect(plan.apiModel).toBe("wan3.0-video");
    expect(plan.compiledText).toBe("Image 1 dances to Audio 1");
    expect(plan.payload.input.media!.map((m) => m.type)).toEqual(["reference_image", "reference_video", "reference_audio"]);
    expect(plan.payload.input.media![0]!.url).toBe("<image #1: a.bin, 100 bytes>");
    expect(plan.payload.input.negative_prompt).toBeUndefined();
    expect(plan.omittedParams).toContain("negative_prompt");
    expect(plan.payload.parameters).toEqual({ resolution: "720P", ratio: "16:9", duration: 5, audio: false, seed: 7, prompt_extend: true, watermark: false });
  });
  test("wan kf2v sends first_frame then last_frame", () => {
    const refs = [ref("l", 1, "image", "last_frame"), ref("f", 2, "image", "first_frame")];
    const plan = planVideoModel(model("wan3.0-video"), inputs({ mode: "kf2v", refs }));
    expect(plan.payload.input.media!.map((m) => m.type)).toEqual(["first_frame", "last_frame"]);
  });
  test("pixverse t2v uses a size from the table; r2v adds image_url + ref_name; it2v uses resolution", () => {
    const t2v = planVideoModel(model("pixverse-v6"), inputs({ videoParams: { ...DEFAULT_VIDEO_PARAMS, aspectRatio: "9:16", audio: true } }));
    expect(t2v.apiModel).toBe("pixverse/pixverse-v6-t2v");
    expect(t2v.payload.parameters).toMatchObject({ size: "720*1280", duration: 5, audio: true, watermark: false });
    const r2v = planVideoModel(model("pixverse-v6"), inputs({ mode: "r2v", refs: [ref("a", 1, "image"), ref("b", 2, "image")], prompt: "{{ref:b}} meets {{ref:a}}" }));
    expect(r2v.compiledText).toBe("@image2  meets @image1 ");
    expect(r2v.payload.input.media).toEqual([
      { type: "image_url", url: "<image #1: a.bin, 100 bytes>", ref_name: "image1" },
      { type: "image_url", url: "<image #2: b.bin, 100 bytes>", ref_name: "image2" },
    ]);
    const it2v = planVideoModel(model("pixverse-v6"), inputs({ mode: "i2v", refs: [ref("f", 1, "image", "first_frame")] }));
    expect(it2v.apiModel).toBe("pixverse/pixverse-v6-it2v");
    expect(it2v.payload.parameters.resolution).toBe("720P");
    expect(it2v.payload.parameters.size).toBeUndefined();
    expect(it2v.omittedParams).toContain("ratio");
    expect(it2v.payload.input.media).toEqual([{ type: "image_url", url: "<image #1: f.bin, 100 bytes>" }]);
  });
  test("vidu r2v sends resolution + size and image media; drama omits audio", () => {
    const plan = planVideoModel(model("vidu-q3-drama"), inputs({ mode: "r2v", refs: [ref("a", 1, "image")], prompt: "{{ref:a}} runs", videoParams: { ...DEFAULT_VIDEO_PARAMS, audio: true } }));
    expect(plan.ok).toBe(true);
    expect(plan.compiledText).toBe("图1 runs");
    expect(plan.payload.parameters).toMatchObject({ resolution: "720P", size: "1280*720" });
    expect(plan.payload.parameters.audio).toBeUndefined();
    expect(plan.omittedParams).toContain("audio");
    expect(plan.payload.input.media).toEqual([{ type: "image", url: "<image #1: a.bin, 100 bytes>" }]);
  });
});

describe("eligibility", () => {
  test("mode, resolution, duration, ratio and ref counts make a model ineligible", () => {
    expect(planVideoModel(model("vidu-q2-pro-fast"), inputs()).error).toContain("does not support text-to-video");
    expect(planVideoModel(model("vidu-q3-ad"), inputs({ mode: "r2v", refs: [ref("a", 1, "image")], videoParams: { ...DEFAULT_VIDEO_PARAMS, resolution: "480P" } })).ok).toBe(false);
    expect(planVideoModel(model("wan3.0-video"), inputs({ videoParams: { ...DEFAULT_VIDEO_PARAMS, duration: 1 } })).error).toContain("2-30s");
    expect(planVideoModel(model("vidu-q3-drama"), inputs({ mode: "r2v", refs: [ref("a", 1, "image")], videoParams: { ...DEFAULT_VIDEO_PARAMS, aspectRatio: "1:1" } })).ok).toBe(false);
    const eight = Array.from({ length: 8 }, (_, i) => ref(`r${i}`, i + 1, "image"));
    const plan = planVideoModel(model("pixverse-v6"), inputs({ mode: "r2v", refs: eight }));
    expect(plan.ok).toBe(false);
    expect(plan.error).toMatch(/at most 7 reference image.*not sent to the API\.$/);
    expect(planVideoModel(model("pixverse-v6"), inputs({ mode: "r2v", refs: [ref("v", 1, "video")] })).ok).toBe(false);
  });
  test("HappyWan takes up to 45s while Wan 3.0 stops at 30s", () => {
    const long = inputs({ videoParams: { ...DEFAULT_VIDEO_PARAMS, duration: 45 } });
    for (const key of ["happywan", "happywan-prime"]) {
      expect(planVideoModel(model(key), long)).toMatchObject({ ok: true, apiModel: key });
    }
    expect(planVideoModel(model("wan3.0-video"), long).error).toContain("2-30s");
  });
  test("HappyWan edit forces adaptive ratio and duration -1, whatever is selected; no seed / prompt_extend", () => {
    const refs = [ref("v", 1, "video"), ref("a", 2, "image")];
    const plan = planVideoModel(model("happywan"), inputs({ mode: "edit", refs, seed: 3, promptExtend: true, videoParams: { ...DEFAULT_VIDEO_PARAMS, duration: 99, aspectRatio: "1:1" } }));
    expect(plan.ok).toBe(true);
    expect(plan.payload.input.media!.map((m) => m.type)).toEqual(["reference_video", "reference_image"]);
    expect(plan.payload.parameters).toMatchObject({ ratio: "adaptive", duration: -1, reference_task_type: "edit" });
    expect(plan.payload.parameters.seed).toBeUndefined();
    expect(plan.payload.parameters.prompt_extend).toBeUndefined();
    expect(plan.omittedParams).toEqual(expect.arrayContaining(["seed", "prompt_extend"]));
    expect(planVideoModel(model("wan3.0-video"), inputs({ mode: "edit", refs })).error).toContain("does not support video editing");
  });
  test("HappyWan extend, smart duration, last frame and mov; other models omit them", () => {
    const params = { ...DEFAULT_VIDEO_PARAMS, duration: -1, returnLastFrame: true, outputFormat: "mov" as const };
    const plan = planVideoModel(model("happywan-prime"), inputs({ mode: "extend", refs: [ref("v", 1, "video")], videoParams: params }));
    expect(plan.ok).toBe(true);
    expect(plan.payload.parameters).toMatchObject({ duration: -1, reference_task_type: "extend", return_last_frame: true, output_format: "mov" });
    expect(planVideoModel(model("wan3.0-video"), inputs({ videoParams: params })).error).toContain("smart duration");
    const wan = planVideoModel(model("wan3.0-video"), inputs({ videoParams: { ...params, duration: 5 } }));
    expect(wan.ok).toBe(true);
    expect(wan.omittedParams).toEqual(expect.arrayContaining(["return_last_frame", "output_format"]));
    expect(wan.payload.parameters.return_last_frame).toBeUndefined();
  });
  test("a last frame alone runs on HappyWan only", () => {
    const refs = [ref("l", 1, "image", "last_frame")];
    expect(planVideoModel(model("happywan"), inputs({ mode: "i2v", refs })).payload.input.media!.map((m) => m.type)).toEqual(["last_frame"]);
    expect(planVideoModel(model("wan3.0-video"), inputs({ mode: "i2v", refs })).error).toContain("needs a first frame");
  });
  test("models flagged unreleased are not pre-blocked", () => {
    expect(planVideoModel({ ...model("happywan"), unreleased: true }, inputs()).ok).toBe(true);
  });
});

describe("validation", () => {
  test("default catalog validates and contains the requested models", () => {
    const keys = validateVideoCatalog(structuredClone(DEFAULT_VIDEO_CATALOG)).models.map((m) => m.key);
    expect(keys).toEqual(["wan3.0-video", "wan3.0-video-prime", "happywan", "happywan-prime", "pixverse-v6", "vidu-q3-mix", "vidu-q3-ad", "vidu-q3-drama", "vidu-q2-pro-fast"]);
  });
  test("catalog rejects bad families, modes, duplicate keys and templates without {n}", () => {
    const base = structuredClone(DEFAULT_VIDEO_CATALOG.models[0]!);
    expect(status(() => validateVideoCatalog({ models: [{ ...base, family: "sora" }] }))).toBe(400);
    expect(status(() => validateVideoCatalog({ models: [{ ...base, modes: { x2v: "m" } }] }))).toBe(400);
    expect(status(() => validateVideoCatalog({ models: [base, base] }))).toBe(400);
    expect(status(() => validateVideoCatalog({ models: [{ ...base, refTemplates: { image: "img" } }] }))).toBe(400);
    expect(status(() => validateVideoCatalog({ models: [] }))).toBe(400);
  });
  test("videoParams merge is strict; stored params are lenient", () => {
    expect(mergeVideoParams(DEFAULT_VIDEO_PARAMS, { duration: 10, audio: true })).toEqual({ ...DEFAULT_VIDEO_PARAMS, duration: 10, audio: true });
    for (const bad of [{ duration: 0 }, { duration: 46 }, { duration: 2.5 }, { resolution: "4K" }, { aspectRatio: "2:1" }, { audio: "yes" }, { fps: 30 }]) {
      expect(status(() => mergeVideoParams(DEFAULT_VIDEO_PARAMS, bad))).toBe(400);
    }
    expect(parseStoredVideoParams("not json")).toEqual(DEFAULT_VIDEO_PARAMS);
    expect(parseStoredVideoParams('{"duration":99,"resolution":"1080P"}')).toEqual({ ...DEFAULT_VIDEO_PARAMS, resolution: "1080P" });
  });
  test("upload classification and magic bytes", () => {
    expect(classifyUpload("video", "clip.MP4", "ref")).toMatchObject({ ext: "mp4", media: "video" });
    expect(classifyUpload("video", "voice.wav", "ref").media).toBe("audio");
    expect(status(() => classifyUpload("video", "clip.mp4", "first_frame"))).toBe(400);
    expect(status(() => classifyUpload("image", "clip.mp4", "ref"))).toBe(400);
    expect(status(() => classifyUpload("image", "a.png", "first_frame"))).toBe(400);
    expect(status(() => classifyUpload("video", "a.gif", "ref"))).toBe(400);
    const box = (type: string) => new Uint8Array([0, 0, 0, 16, ...[...type].map((c) => c.charCodeAt(0)), 0, 0, 0, 0]);
    expect(avMagicMatches(box("ftyp"), "mp4")).toBe(true);
    expect(avMagicMatches(box("moov"), "mov")).toBe(true);
    expect(avMagicMatches(box("moov"), "mp4")).toBe(false);
    expect(avMagicMatches(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0]), "webm")).toBe(true);
    expect(avMagicMatches(new TextEncoder().encode("ID3\u0004rest"), "mp3")).toBe(true);
    expect(avMagicMatches(new TextEncoder().encode("RIFF\0\0\0\0WAVEfmt "), "wav")).toBe(true);
    expect(avMagicMatches(new Uint8Array([0xff, 0xf1, 0x50, 0x80]), "aac")).toBe(true);
    expect(avMagicMatches(new TextEncoder().encode("hello world!"), "mp3")).toBe(false);
  });
});

describe("cost and URLs", () => {
  const catalog = DEFAULT_VIDEO_CATALOG.models;
  test("wan bills usage.duration at the served model's tier", () => {
    const prime = model("wan3.0-video-prime");
    expect(estimateVideoCost({ model: prime, catalog, resolution: "720P", audio: false, requestedSeconds: 5, usage: { served_model: "wan3.0-video-prime", duration: 5 } })).toBe(0.7);
    expect(estimateVideoCost({ model: prime, catalog, resolution: "720P", audio: false, requestedSeconds: 5, usage: { served_model: "wan3.0-video", duration: 8 } })).toBe(0.8);
  });
  test("others bill output seconds, with the audio price when audio is on", () => {
    const pix = model("pixverse-v6");
    expect(estimateVideoCost({ model: pix, catalog, resolution: "720P", audio: false, requestedSeconds: 5, usage: { output_video_duration: 5 } })).toBe(0.2);
    expect(estimateVideoCost({ model: pix, catalog, resolution: "720P", audio: true, requestedSeconds: 5, usage: {} })).toBe(0.27);
    expect(estimateVideoCost({ model: pix, catalog, resolution: "480P", audio: false, requestedSeconds: 5, usage: {} })).toBeUndefined();
  });
  test("HappyWan bills input video seconds and output seconds at separate prices", () => {
    const prime = model("happywan-prime");
    expect(estimateVideoCost({ model: prime, catalog, resolution: "720P", audio: false, requestedSeconds: -1, usage: { input_video_duration: 10, output_video_duration: 10 } })).toBe(0.084 * 10 + 0.14 * 10);
    expect(estimateVideoCost({ model: prime, catalog, resolution: "720P", audio: false, requestedSeconds: -1, usage: {} })).toBeUndefined();
  });
  test("output duration: Wan never uses usage.duration (billed input + output seconds)", () => {
    expect(outputSeconds({ duration: 15 }, "wan")).toBeUndefined();
    expect(outputSeconds({ duration: 15, output_video_duration: 5 }, "wan")).toBe(5);
    expect(outputSeconds({ duration: 15 }, undefined)).toBeUndefined();
    expect(outputSeconds({ duration: 8 }, "pixverse")).toBe(8);
    expect(outputSeconds({ duration: 8, output_video_duration: 6 }, "vidu")).toBe(6);
    expect(outputSeconds(null, "vidu")).toBeUndefined();
  });
  test("catalog: only Wan may accept reference video/audio", () => {
    const pix = model("pixverse-v6");
    for (const maxRefs of [{ ...pix.maxRefs, video: 1 }, { ...pix.maxRefs, audio: 2 }]) {
      expect(() => validateVideoCatalog({ models: [{ ...pix, maxRefs }] })).toThrow("must be 0 for the pixverse family");
    }
    expect(() => validateVideoCatalog({ models: [{ ...model("wan3.0-video"), maxRefs: { image: 1, video: 3, audio: 3 } }] })).not.toThrow();
  });
  test("upload policy: endpoints outside intl/Singapore never fall back to the intl host", () => {
    for (const origin of [
      "https://dashscope-intl.aliyuncs.com", // already the intl host, so asked once
      "https://dashscope.aliyuncs.com",
      "https://dashscope-us.aliyuncs.com",
      "https://ws-1.cn-beijing.maas.aliyuncs.com",
      "https://ws-1.eu-central-1.maas.aliyuncs.com",
      "https://ap-southeast-1.example.com",
    ]) expect(policyOrigins(`${origin}/api/v1`)).toEqual([origin]);
  });
  test("video URLs live on the endpoint origin; the upload policy only falls back for intl/Singapore hosts", () => {
    const ep = "https://ws-1.ap-southeast-1.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation";
    expect(videoSynthesisUrl(ep)).toBe("https://ws-1.ap-southeast-1.maas.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis");
    expect(videoTaskUrl(ep, "t/1")).toBe("https://ws-1.ap-southeast-1.maas.aliyuncs.com/api/v1/tasks/t%2F1");
    expect(policyOrigins(ep)).toEqual(["https://ws-1.ap-southeast-1.maas.aliyuncs.com", "https://dashscope-intl.aliyuncs.com"]);
    expect(policyOrigins("http://127.0.0.1:9/x")).toEqual(["http://127.0.0.1:9"]);
    expect(policyOrigins("https://evil.example.com/aliyuncs.com")).toEqual(["https://evil.example.com"]);
  });
});
