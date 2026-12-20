/**
 * Default video catalog: Model Studio (Singapore) video models with USD per-second prices from the
 * Model Studio pricing / model pages (docs checked 2026-12). Wan models take every mode with one API
 * model id; PixVerse uses one id per mode; Vidu has no t2v/kf2v model in Singapore.
 * HappyWan (`happywan`, `happywan-prime`) uses the Wan 3.0 request format (verified with real calls
 * 2026-12-19) and adds: 2-45 s or smart duration (-1), up to 50 images / 10 videos / 10 audio refs,
 * edit / extend tasks (`reference_task_type`), a last-frame-only start, `return_last_frame`, mov output.
 * It documents no seed or prompt_extend, bills input video seconds too (prime at a lower input price),
 * and one workspace runs about one HappyWan task at a time (both models share one queue).
 */
import { DEFAULT_PROVIDER } from "./model-providers.ts";
import type { VideoCatalog, VideoCatalogModel } from "./video-catalog-store.ts";

const WAN_RATIOS: VideoCatalogModel["aspectRatios"] = ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
const FIVE_RATIOS: VideoCatalogModel["aspectRatios"] = ["16:9", "4:3", "1:1", "3:4", "9:16"];

function wan(key: string, label: string, apiModel: string, prices: [number, number, number], maxSeconds = 30): VideoCatalogModel {
  return {
    key, label, provider: DEFAULT_PROVIDER, family: "wan",
    modes: { t2v: apiModel, i2v: apiModel, kf2v: apiModel, r2v: apiModel },
    pricePerSecond: { "480P": prices[0], "720P": prices[1], "1080P": prices[2] },
    resolutions: ["480P", "720P", "1080P"], durations: { min: 2, max: maxSeconds }, aspectRatios: WAN_RATIOS,
    maxRefs: { image: 10, video: 5, audio: 5 }, supportsAudio: true, supportsNegativePrompt: false,
    refTemplates: { image: "Image {n}", video: "Video {n}", audio: "Audio {n}" },
  };
}

function viduR2v(key: string, label: string, variant: string, extra: Pick<VideoCatalogModel, "pricePerSecond" | "resolutions" | "durations" | "aspectRatios" | "supportsAudio"> & { note?: string }): VideoCatalogModel {
  return {
    key, label, provider: DEFAULT_PROVIDER, family: "vidu", modes: { r2v: `vidu/viduq3-${variant}_reference2video` },
    maxRefs: { image: 7, video: 0, audio: 0 }, supportsNegativePrompt: false, refTemplates: { image: "图{n}" }, ...extra,
  };
}

function happyWan(key: string, label: string, output: [number, number, number], input: [number, number, number]): VideoCatalogModel {
  const base = wan(key, label, key, output, 45);
  return {
    ...base,
    modes: { ...base.modes, edit: key, extend: key },
    inputPricePerSecond: { "480P": input[0], "720P": input[1], "1080P": input[2] },
    maxRefs: { image: 50, video: 10, audio: 10 },
    refTemplates: { image: "@Image{n}", video: "@Video{n}", audio: "@Audio{n}" },
    supportsSeed: false, supportsPromptExtend: false,
    concurrencyGroup: "happywan", maxConcurrent: 1,
    supportsSmartDuration: true, supportsLastFrame: true, supportsLastFrameOnly: true, supportsMov: true,
  };
}

export const DEFAULT_VIDEO_CATALOG: VideoCatalog = {
  models: [
    wan("wan3.0-video", "Wan 3.0 Video", "wan3.0-video", [0.05, 0.1, 0.2]),
    wan("wan3.0-video-prime", "Wan 3.0 Video Prime", "wan3.0-video-prime", [0.068, 0.14, 0.28]),
    happyWan("happywan", "HappyWan", [0.05, 0.1, 0.2], [0.05, 0.1, 0.2]),
    happyWan("happywan-prime", "HappyWan Prime", [0.068, 0.14, 0.28], [0.0408, 0.084, 0.168]),
    {
      key: "pixverse-v6", label: "PixVerse V6", provider: DEFAULT_PROVIDER, family: "pixverse",
      modes: { t2v: "pixverse/pixverse-v6-t2v", i2v: "pixverse/pixverse-v6-it2v", kf2v: "pixverse/pixverse-v6-kf2v", r2v: "pixverse/pixverse-v6-r2v" },
      pricePerSecond: { "360P": 0.023, "540P": 0.032, "720P": 0.04, "1080P": 0.08 },
      audioPricePerSecond: { "360P": 0.032, "540P": 0.04, "720P": 0.054, "1080P": 0.103 },
      resolutions: ["360P", "540P", "720P", "1080P"], durations: { min: 1, max: 15 }, aspectRatios: FIVE_RATIOS,
      maxRefs: { image: 7, video: 0, audio: 0 }, supportsAudio: true, supportsNegativePrompt: false,
      refTemplates: { image: "@image{n} " },
      note: "Activate PixVerse in the Model Studio console first (Singapore only)",
    },
    viduR2v("vidu-q3-mix", "Vidu Q3 Mix (R2V)", "mix", {
      pricePerSecond: { "540P": 0.08, "720P": 0.12, "1080P": 0.145 },
      resolutions: ["540P", "720P", "1080P"], durations: { min: 1, max: 16 }, aspectRatios: FIVE_RATIOS, supportsAudio: true,
    }),
    viduR2v("vidu-q3-ad", "Vidu Q3 Ad (R2V)", "ad", {
      pricePerSecond: { "720P": 0.125, "1080P": 0.15 },
      resolutions: ["720P", "1080P"], durations: { min: 3, max: 15 }, aspectRatios: FIVE_RATIOS, supportsAudio: true,
    }),
    viduR2v("vidu-q3-drama", "Vidu Q3 Drama (R2V)", "drama", {
      pricePerSecond: { "720P": 0.14, "1080P": 0.14 },
      resolutions: ["720P", "1080P"], durations: { min: 2, max: 15 }, aspectRatios: ["16:9", "9:16"], supportsAudio: false,
      note: "Always generates audio; the audio switch has no effect",
    }),
    {
      key: "vidu-q2-pro-fast", label: "Vidu Q2 Pro Fast (I2V)", provider: DEFAULT_PROVIDER, family: "vidu", modes: { i2v: "vidu/viduq2-pro-fast_img2video" },
      pricePerSecond: { "720P": 0.016, "1080P": 0.032 },
      resolutions: ["720P", "1080P"], durations: { min: 1, max: 10 }, aspectRatios: ["adaptive"],
      maxRefs: { image: 0, video: 0, audio: 0 }, supportsAudio: false, supportsNegativePrompt: false,
    },
  ],
};
