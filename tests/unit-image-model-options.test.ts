/** Unit tests: optional image model settings (request parameters, validation), cost estimate and usage counts. */
import { describe, expect, test } from "bun:test";
import { DEFAULT_CATALOG, validateCatalog, type CatalogModel } from "../src/server/catalog-store.ts";
import { extractMeta } from "../src/server/generation-result-meta.ts";
import { estimateImageCost } from "../src/server/image-cost-estimate.ts";
import { buildBody, planModel, type GenerationInputs } from "../src/server/upstream-payload-builder.ts";

const byKey = (key: string): CatalogModel => DEFAULT_CATALOG.models.find((m) => m.key === key)!;
const base = byKey("qwen-image-3.5");
const fast = byKey("qwen-image-3.5-fast");
const inputs: GenerationInputs = {
  compiledText: "a mug", negativePrompt: "", size: "1024*1024", n: 1, seed: null, promptExtend: true,
  refs: [{ id: "a", order: 1, filename: "a.png", bytes: 10 }],
};
const plain = { size: "1024*1024", n: 1, prompt_extend: true, watermark: false };
const params = (model: CatalogModel, over: Partial<GenerationInputs> = {}) => planModel(model, { ...inputs, ...over }).payload.parameters;

describe("request parameters", () => {
  test("models without the optional settings keep the same body", () => {
    for (const m of DEFAULT_CATALOG.models.filter((d) => d.key !== fast.key)) expect(params(m)).toEqual(plain);
  });

  test("the fast entry calls the same API model with direct rewriting and no thinking", () => {
    expect(buildBody(fast, inputs, []).body.model).toBe("qwen-image-3.5");
    expect(params(fast)).toEqual({ ...plain, prompt_extend_mode: "direct", enable_thinking: false });
  });

  test("rewriting settings are left out when the task does not rewrite the prompt", () => {
    expect(params(fast, { promptExtend: false })).toEqual({ ...plain, prompt_extend: false });
  });

  test("force_rgba is sent only when on, with or without references", () => {
    expect(params({ ...base, forceRgba: true }, { refs: [] })).toEqual({ ...plain, force_rgba: true });
    expect(params({ ...base, forceRgba: false, consistentEdit: false })).toEqual(plain);
  });

  test("consistent_edit needs a reference image and is reported as omitted otherwise", () => {
    const model = { ...base, consistentEdit: true };
    expect(planModel(model, inputs)).toMatchObject({ omittedParams: [], payload: { parameters: { consistent_edit: true } } });
    const without = planModel(model, { ...inputs, refs: [] });
    expect(without.omittedParams).toEqual(["consistent_edit"]);
    expect(without.payload.parameters).toEqual(plain);
  });
});

describe("catalog validation", () => {
  const validate = (extra: Record<string, unknown>) => validateCatalog({ models: [{ ...base, ...extra }], refTemplate: "image {n}" }).models[0]!;

  test("the default catalog and every optional field survive a round trip", () => {
    expect(validateCatalog(JSON.parse(JSON.stringify(DEFAULT_CATALOG)))).toEqual(DEFAULT_CATALOG);
    const extra = { promptExtendMode: "agent", enableThinking: true, forceRgba: false, consistentEdit: true, inputPricePerImage: 0 };
    expect(validate(extra)).toEqual({ ...base, ...extra } as CatalogModel);
  });

  test("absent and null fields stay absent", () => {
    const nulls = { promptExtendMode: null, enableThinking: null, forceRgba: null, consistentEdit: null, inputPricePerImage: null };
    const { inputPricePerImage: _drop, ...rest } = base;
    expect(Object.keys(validate(nulls)).sort()).toEqual(Object.keys(rest).sort());
  });

  test("wrong values are rejected with the field name", () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ promptExtendMode: "turbo" }, "promptExtendMode"], [{ enableThinking: "no" }, "enableThinking"], [{ forceRgba: 1 }, "forceRgba"],
      [{ consistentEdit: "yes" }, "consistentEdit"], [{ inputPricePerImage: -1 }, "inputPricePerImage"], [{ inputPricePerImage: "0.1" }, "inputPricePerImage"],
      [{ forceRgba: true, consistentEdit: true }, "forceRgba and consistentEdit cannot both be on"],
    ];
    for (const [extra, message] of bad) expect(() => validate(extra)).toThrow(message);
  });
});

describe("cost and usage", () => {
  test("reference images are billed once per request, on top of each output image", () => {
    expect(estimateImageCost(base, { size: "1024*1024", outputImages: 1, refImages: 0 })).toBe(0.012);
    expect(estimateImageCost(base, { size: "1024*1024", outputImages: 4, refImages: 3 })).toBe(0.072);
    expect(estimateImageCost(base, { size: "2048*2048", outputImages: 2, refImages: 1 })).toBe(0.056);
  });

  test("a model without an input price costs the same with references", () => {
    expect(estimateImageCost(byKey("qwen-image-2.1-pro"), { size: "1024*1024", outputImages: 2, refImages: 5 })).toBe(0.08);
  });

  test("the image count comes from image_count, else output_image_count", () => {
    expect(extractMeta({ usage: { image_count: 2 } }).imageCount).toBe(2);
    expect(extractMeta({ usage: { input_image_count: 3, output_image_count: 4, output_width: 1024, output_height: 1024 } }).imageCount).toBe(4);
    expect(extractMeta({ usage: { input_image_count: 3 } }).imageCount).toBeUndefined();
  });
});
