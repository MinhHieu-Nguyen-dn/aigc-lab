/** API tests: image translation jobs end to end against the mock Aidge, validation, errors and delete. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  createAidgeHarness, filesPath, MOCK_AIDGE_GOOD_KEY, saveAidgeKey, waitForTranslation, type AidgeHarness,
} from "./helpers/aidge-test-helpers.ts";

let h: AidgeHarness;
beforeAll(async () => {
  h = await createAidgeHarness();
});
afterAll(async () => {
  await h.close();
});

const body = (over: Record<string, unknown> = {}) => ({
  imageUrl: "https://example.com/product.jpg", sourceLanguage: "zh", targetLanguage: "en", ...over,
});

describe("image translation", () => {
  test("no Aidge key -> 400 with a settings hint", async () => {
    const res = await h.api("POST", "/api/translations/image", body());
    expect(res.status).toBe(400);
    expect(res.data.error).toBe("Aidge API key is not configured. Add it in Global settings.");
  });

  test("languages endpoint lists image and video languages with labels", async () => {
    const res = await h.api("GET", "/api/aidge/languages");
    expect(res.data.image.source[0]).toEqual({ code: "auto", label: "Auto-detect" });
    expect(res.data.image.target).toContainEqual({ code: "vi", label: "Vietnamese" });
    expect(res.data.image.target.some((l: { code: string }) => l.code === "auto")).toBe(false);
    expect(res.data.video.source).toContainEqual({ code: "ja", label: "Japanese", capabilities: ["speech"] });
    expect(res.data.video.target).toContainEqual({ code: "uk", label: "Ukrainian", capabilities: ["visual"] });
  });

  test("submit -> 202 running -> done with a local copy served under /files/translations", async () => {
    await saveAidgeKey(h);
    h.aidge.requests.length = 0;
    const res = await h.api("POST", "/api/translations/image", body({ glossary: "杯子:mug", includingProductArea: true }));
    expect(res.status).toBe(202);
    expect(res.data).toMatchObject({ kind: "image", status: "running", estimatedCostUsd: null });
    expect(res.data.id).toMatch(/^tj_/);
    expect(res.data.request.headers.authorization).toBe("Bearer <API key hidden>");
    expect(res.data.request.url).toBe(`${h.aidge.url}/?Format=JSON`);
    expect(res.data.request.params).toEqual({
      SourceLanguage: "zh", TargetLanguage: "en", ImageUrl: "https://example.com/product.jpg",
      IncludingProductArea: "true", UseImageEditor: "true", Glossary: "杯子:mug", Async: "true",
    });

    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("done");
    expect(job.upstreamTaskId).toBeString();
    expect(job.estimatedCostUsd).toBe(0.013);
    expect(job.requestId).toBeString();
    expect(job.result.sourceUrl).toBe("https://example.com/product.jpg");
    expect(job.result.usage).toEqual({ ProcessedImageCount: 1 });
    expect(job.result.textAreas).toEqual([{ source: "源文本", translated: "Translated text" }]);
    const [image] = job.result.images;
    expect(image.language).toBe("en");
    expect(image.url).toBe(`/files/translations/${job.id}/en-0.png`);
    expect(image.remoteUrl).toContain(`${h.aidge.url}/files/result-0.png`);
    const file = await fetch(h.app.url + image.url);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toContain("image/png");
    // One submit, then queries: queued, in progress, completed.
    expect(h.aidge.requests.map((r) => r.action)).toEqual([
      "ImageTranslationPro", "QueryAsyncTaskResult", "QueryAsyncTaskResult", "QueryAsyncTaskResult",
    ]);
    expect(h.aidge.requests[0]!.params.IncludingProductArea).toBe("true");
    expect(h.aidge.requests[1]!.params.TaskId).toBe(job.upstreamTaskId);
  });

  test("upstream error -> job error with the Aidge code and a public-URL hint for localhost inputs", async () => {
    const res = await h.api("POST", "/api/translations/image", body({ imageUrl: "http://127.0.0.1:9/fail.png" }));
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("error");
    expect(job.error.code).toBe("ImageDownloadFailed");
    expect(job.error.message).toContain("ImageDownloadFailed: Failed to download the image");
    expect(job.error.message).toContain("needs a public URL");
    expect(job.estimatedCostUsd).toBeNull();
  });

  test("result download failure still completes, keeping the remote URL", async () => {
    const res = await h.api("POST", "/api/translations/image", body({ imageUrl: "https://example.com/nodownload.png" }));
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("done");
    expect(job.result.images[0]).toMatchObject({ url: null, remoteUrl: `${h.aidge.url}/files/missing.png` });
    expect(job.result.images[0].note).toContain("HTTP 404");
  });

  test.each([
    [{ imageUrl: "data:image/png;base64,AAAA" }, "public http(s) URL"],
    [{ imageUrl: 5 }, "imageUrl"],
    [{ sourceLanguage: "xx" }, "Unsupported image source language"],
    [{ targetLanguage: "auto" }, "Unsupported image target language"],
    [{ targetLanguage: "zh" }, "must differ"],
    [{ glossary: "x".repeat(2001) }, "at most 2000"],
    [{ useImageEditor: "yes" }, "boolean"],
  ])("validation: %j -> 400", async (over, message) => {
    const res = await h.api("POST", "/api/translations/image", body(over));
    expect(res.status).toBe(400);
    expect(res.data.error).toContain(message);
  });

  test("list filters by kind, newest first; DELETE removes the row and its files", async () => {
    const list = await h.api("GET", "/api/translations?kind=image");
    expect(list.data.jobs.length).toBe(3);
    expect(list.data.jobs[0].input.imageUrl).toBe("https://example.com/nodownload.png");
    expect((await h.api("GET", "/api/translations?kind=video")).data.jobs).toEqual([]);
    expect((await h.api("GET", "/api/translations?kind=nope")).status).toBe(400);

    const done = list.data.jobs.find((j: { status: string; result?: { images: Array<{ url: string | null }> } }) => j.result?.images[0]?.url);
    const path = filesPath(h, done.result.images[0].url);
    expect(existsSync(path)).toBe(true);
    expect((await h.api("DELETE", `/api/translations/${done.id}`)).data).toEqual({ deleted: true });
    expect(existsSync(join(h.imagesDir, "translations", done.id))).toBe(false);
    expect((await h.api("GET", `/api/translations/${done.id}`)).status).toBe(404);
    expect((await h.api("DELETE", `/api/translations/${done.id}`)).status).toBe(404);
  });

  test("/files only exposes projects and translations, never the key file", async () => {
    expect((await fetch(`${h.app.url}/files/aidge-credentials.json`)).status).toBe(404);
    expect((await fetch(`${h.app.url}/files/translations/..%2Faidge-credentials.json`)).status).toBe(404);
  });

  test("a task Aidge accepts and then fails -> job error with its code", async () => {
    const res = await h.api("POST", "/api/translations/image", body({ imageUrl: "https://example.com/unreachable.png" }));
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("error");
    expect(job.error).toEqual({ code: "ImageDownloadFailed", message: "Failed to download the image" });
    expect(job.upstreamTaskId).toBeString();
  });

  test("restart resumes polling an image job that already has a task id", async () => {
    h.aidge.state.inProgressPolls = 1_000_000;
    const res = await h.api("POST", "/api/translations/image", body());
    while (!(await h.api("GET", `/api/translations/${res.data.id}`)).data.upstreamTaskId) await Bun.sleep(10);
    await h.restart();
    h.aidge.state.inProgressPolls = 0;
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("done");
    expect(job.result.images[0].url).toBe(`/files/translations/${job.id}/en-0.png`);
  });

  test("restart marks an image job that never got a task id as interrupted", async () => {
    const res = await h.api("POST", "/api/translations/image", body());
    await waitForTranslation(h, res.data.id);
    // Simulate a crash during the submit call: the row was left "running" by a process that is gone.
    h.app.ctx.db.query("UPDATE translation_jobs SET status = 'running', result = NULL, upstream_task_id = NULL WHERE id = ?").run(res.data.id);
    await h.restart();
    const job = (await h.api("GET", `/api/translations/${res.data.id}`)).data;
    expect(job.status).toBe("error");
    expect(job.error).toEqual({ code: "Interrupted", message: "Interrupted by server restart" });
  });

  test("no response ever contained the API key", () => {
    for (const text of h.responses) expect(text).not.toContain(MOCK_AIDGE_GOOD_KEY);
  });
});
