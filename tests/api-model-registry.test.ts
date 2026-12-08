/** API tests: model registry (providers, added and removed models, translation operations). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAidgeHarness, saveAidgeKey, waitForTranslation, type AidgeHarness } from "./helpers/aidge-test-helpers.ts";

let h: AidgeHarness;
beforeAll(async () => {
  h = await createAidgeHarness();
});
afterAll(async () => {
  await h.close();
});

const imageBody = { imageUrl: "https://example.com/product.jpg", sourceLanguage: "zh", targetLanguage: "en" };

describe("providers", () => {
  test("lists Model Studio and stamps it on every default model", async () => {
    expect((await h.api("GET", "/api/model-providers")).data).toEqual({ providers: [{ id: "model-studio", label: "Alibaba Cloud Model Studio" }] });
    for (const path of ["/api/catalog", "/api/video-catalog", "/api/translation-catalog"]) {
      const { data } = await h.api("GET", path);
      expect(data.models.map((m: { provider: string }) => m.provider)).toEqual(data.models.map(() => "model-studio"));
    }
  });

  test("a catalog saved without a provider gets the default one; an unknown provider is rejected", async () => {
    const { data: catalog } = await h.api("GET", "/api/catalog");
    const legacy = { ...catalog, models: catalog.models.map(({ provider: _drop, ...m }: Record<string, unknown>) => m) };
    expect((await h.api("PUT", "/api/catalog", legacy)).data).toEqual(catalog);
    const bad = await h.api("PUT", "/api/catalog", { ...catalog, models: [{ ...catalog.models[0], provider: "elsewhere" }] });
    expect(bad.status).toBe(400);
    expect(bad.data.error).toContain("models[0].provider");
  });
});

describe("removing a model", () => {
  test("drops it from task selections instead of failing the next compile", async () => {
    const { data: original } = await h.api("GET", "/api/catalog");
    const [first, second] = original.models;
    const project = (await h.api("POST", "/api/projects", { name: "p" })).data;
    const task = (await h.api("POST", `/api/projects/${project.id}/tasks`, { name: "t" })).data;
    await h.api("PATCH", `/api/tasks/${task.id}`, { prompt: "a mug", models: [first.key, second.key] });

    await h.api("PUT", "/api/catalog", { ...original, models: original.models.slice(1) });
    expect((await h.api("GET", `/api/tasks/${task.id}`)).data.models).toEqual([second.key]);
    expect((await h.api("GET", `/api/projects/${project.id}/tasks`)).data[0].models).toEqual([second.key]);
    expect((await h.api("POST", `/api/tasks/${task.id}/compile`, {})).status).toBe(200);

    // The stored selection is untouched, so putting the model back restores it.
    await h.api("PUT", "/api/catalog", original);
    expect((await h.api("GET", `/api/tasks/${task.id}`)).data.models).toEqual([first.key, second.key]);
  });
});

describe("translation registry", () => {
  const added = { key: "image-translation-next", label: "Image Translation Next", kind: "image", action: "ImageTranslationNext" };

  test("an added operation is the one sent to Aidge when selected; the first stays the default", async () => {
    await saveAidgeKey(h);
    const { data: catalog } = await h.api("GET", "/api/translation-catalog");
    const saved = await h.api("PUT", "/api/translation-catalog", { models: [...catalog.models, added] });
    expect(saved.status).toBe(200);
    expect(saved.data.models.at(-1)).toEqual({ ...added, provider: "model-studio" });

    const chosen = await h.api("POST", "/api/translations/image", { ...imageBody, model: added.key });
    expect(chosen.data.request.headers["x-acs-action"]).toBe("ImageTranslationNext");
    await waitForTranslation(h, chosen.data.id);

    const fallback = await h.api("POST", "/api/translations/image", imageBody);
    expect(fallback.data.request.headers["x-acs-action"]).toBe("ImageTranslationPro");
    await waitForTranslation(h, fallback.data.id);
  });

  test("an unknown model or one of the other kind is rejected", async () => {
    for (const model of ["nope", "video-translation"]) {
      const res = await h.api("POST", "/api/translations/image", { ...imageBody, model });
      expect(res.status).toBe(400);
      expect(res.data.error).toBe(`Unknown image translation model '${model}'`);
    }
  });

  test("keeps one model per kind and refuses operation names that could not be a header value", async () => {
    const { data: catalog } = await h.api("GET", "/api/translation-catalog");
    const onlyImage = await h.api("PUT", "/api/translation-catalog", { models: catalog.models.filter((m: { kind: string }) => m.kind === "image") });
    expect(onlyImage.data.error).toBe("Keep at least one video translation model");
    const injected = await h.api("PUT", "/api/translation-catalog", { models: [...catalog.models, { ...added, key: "x", action: "A\r\nx-evil: 1" }] });
    expect(injected.status).toBe(400);
  });
});
