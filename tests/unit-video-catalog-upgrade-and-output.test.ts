// Saved-catalog upgrade, image-ref inlining, result file extension and requested seconds.
import { describe, expect, test } from "bun:test";
import { DEFAULT_VIDEO_CATALOG } from "../src/server/video-catalog-defaults.ts";
import {
  CATALOG_DEFAULTS_VERSION, fillFromDefault, inlinesImageRefs,
} from "../src/server/video-catalog-optional-fields.ts";
import type { VideoCatalogModel } from "../src/server/video-catalog-store.ts";
import { requestedSecondsFor } from "../src/server/video-cost-estimate.ts";
import { resultFileExt } from "../src/server/video-output-format.ts";
import { DEFAULT_VIDEO_PARAMS } from "../src/server/video-params-validation.ts";

const byKey = (key: string) => {
  const m = DEFAULT_VIDEO_CATALOG.models.find((x) => x.key === key);
  if (!m) throw new Error(`no default ${key}`);
  return m;
};

describe("saved catalog upgrade", () => {
  test("raises stored HappyWan ref limits once and stamps the version", () => {
    const base = byKey("happywan");
    const stored: VideoCatalogModel = { ...structuredClone(base), maxRefs: { image: 9, video: 3, audio: 1 }, defaultsVersion: undefined };
    const up = fillFromDefault(stored, DEFAULT_VIDEO_CATALOG.models);
    expect(up.maxRefs).toEqual(base.maxRefs);
    expect(up.defaultsVersion).toBe(CATALOG_DEFAULTS_VERSION);
    // An already-upgraded model keeps the user's later edits.
    const edited = { ...up, maxRefs: { image: 5, video: 1, audio: 0 } };
    expect(fillFromDefault(edited, DEFAULT_VIDEO_CATALOG.models).maxRefs).toEqual({ image: 5, video: 1, audio: 0 });
  });

  test("leaves models without a default untouched", () => {
    const custom = { ...structuredClone(byKey("happywan")), key: "my-custom", defaultsVersion: undefined };
    expect(fillFromDefault(custom, DEFAULT_VIDEO_CATALOG.models)).toBe(custom);
  });
});

describe("image ref inlining", () => {
  test("HappyWan uploads images, small wan models inline them", () => {
    expect(inlinesImageRefs(byKey("happywan"))).toBe(false);
    const smallWan = DEFAULT_VIDEO_CATALOG.models.find((m) => m.family === "wan" && m.maxRefs.image <= 10);
    if (smallWan) expect(inlinesImageRefs(smallWan)).toBe(true);
  });
});

describe("result file extension and requested seconds", () => {
  const hw = byKey("happywan");
  test("follows the submitted payload's output_format", () => {
    expect(resultFileExt({ parameters: { output_format: "mov" } }, DEFAULT_VIDEO_PARAMS, hw)).toBe("mov");
    expect(resultFileExt({ parameters: {} }, { ...DEFAULT_VIDEO_PARAMS, outputFormat: "mov" }, hw)).toBe("mp4");
  });
  test("requested seconds are unknown for edit and smart duration", () => {
    expect(requestedSecondsFor({ ...DEFAULT_VIDEO_PARAMS, duration: 8 }, "t2v")).toBe(8);
    expect(requestedSecondsFor({ ...DEFAULT_VIDEO_PARAMS, duration: -1 }, "t2v")).toBeUndefined();
    expect(requestedSecondsFor({ ...DEFAULT_VIDEO_PARAMS, duration: 8 }, "edit")).toBeUndefined();
  });
});
