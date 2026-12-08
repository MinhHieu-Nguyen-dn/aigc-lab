/** Model registry on workerd + D1: providers, translation catalog and removed models. */
import { describe, expect, it } from "vitest";
import { api, login } from "./helpers.ts";

const json = async (res: Response) => (await res.json()) as any;

describe("model registry", () => {
  it("serves providers and persists an added translation operation", async () => {
    const cookie = await login();
    expect(await json(await api("GET", "/api/model-providers", cookie))).toEqual({ providers: [{ id: "model-studio", label: "Alibaba Cloud Model Studio" }] });
    const catalog = await json(await api("GET", "/api/translation-catalog", cookie));
    const added = { key: "video-next", label: "Video Next", kind: "video", action: "VideoTranslationNext" };
    expect((await api("PUT", "/api/translation-catalog", cookie, { models: [...catalog.models, added] })).status).toBe(200);
    const saved = await json(await api("GET", "/api/translation-catalog", cookie));
    expect(saved.models.at(-1)).toEqual({ ...added, provider: "model-studio" });
  });

  it("drops a removed model from task selections", async () => {
    const cookie = await login();
    const original = await json(await api("GET", "/api/catalog", cookie));
    const [first, second] = original.models;
    const project = await json(await api("POST", "/api/projects", cookie, { name: "p" }));
    const task = await json(await api("POST", `/api/projects/${project.id}/tasks`, cookie, { name: "t" }));
    await api("PATCH", `/api/tasks/${task.id}`, cookie, { models: [first.key, second.key] });
    await api("PUT", "/api/catalog", cookie, { ...original, models: original.models.slice(1) });
    expect((await json(await api("GET", `/api/tasks/${task.id}`, cookie))).models).toEqual([second.key]);
    expect((await json(await api("GET", `/api/projects/${project.id}/tasks`, cookie)))[0].models).toEqual([second.key]);
  });
});
