/** API tests: video translation jobs (submit, server-side polling, downloads, failures, restart resume). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MOCK_MP3, MOCK_MP4 } from "../scripts/mock-aidge.ts";
import {
  createAidgeHarness, filesPath, MOCK_AIDGE_GOOD_KEY, saveAidgeKey, waitForTranslation, type AidgeHarness,
} from "./helpers/aidge-test-helpers.ts";

let h: AidgeHarness;
beforeAll(async () => {
  h = await createAidgeHarness();
  await saveAidgeKey(h);
});
afterAll(async () => {
  await h.close();
});

const body = (over: Record<string, unknown> = {}) => ({
  videoUrl: "https://example.com/clip.mp4", capabilities: ["speech", "visual"], sourceLanguage: "zh", targetLanguage: "en", ...over,
});

describe("video translation", () => {
  test("submit -> polled until COMPLETED -> video and audio downloaded and served", async () => {
    h.aidge.requests.length = 0;
    const res = await h.api("POST", "/api/translations/video", body({ subtitleMode: "erase", removeLogo: true }));
    expect(res.status).toBe(202);
    expect(res.data).toMatchObject({ kind: "video", status: "running", estimatedCostUsd: null });
    expect(res.data.request.params).toEqual({
      VideoUrl: "https://example.com/clip.mp4", Capabilities: '["speech","visual"]', SourceLanguage: "zh",
      TargetLanguage: "en", SubtitleMode: "erase", RemoveLogo: "true",
    });

    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("done");
    expect(job.upstreamTaskId).toStartWith("task-");
    expect(job.result).toMatchObject({
      videoUrl: `/files/translations/${job.id}/video.mp4`, remoteVideoUrl: `${h.aidge.url}/files/video.mp4`,
      audioUrl: `/files/translations/${job.id}/audio.mp3`, remoteAudioUrl: `${h.aidge.url}/files/audio.mp3`,
      durationSec: 12.5, upstreamStatus: "COMPLETED",
    });
    expect(job.result.usage).toMatchObject({ SpeechTranslationSeconds: 12.5 });
    expect(job.estimatedCostUsd).toBe(0.4875);
    expect(new Uint8Array(readFileSync(filesPath(h, job.result.videoUrl)))).toEqual(MOCK_MP4);
    expect(new Uint8Array(readFileSync(filesPath(h, job.result.audioUrl)))).toEqual(MOCK_MP3);

    const actions = h.aidge.requests.map((r) => r.action);
    expect(actions).toEqual(["VideoTranslation", "QueryAsyncTaskResult", "QueryAsyncTaskResult", "QueryAsyncTaskResult"]);
    expect(h.aidge.requests.every((r) => r.authMode === "authorization-bearer")).toBe(true);

    const range = await fetch(h.app.url + job.result.videoUrl, { headers: { range: "bytes=4-7" } });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 4-7/${MOCK_MP4.length}`);
    expect(await range.text()).toBe("ftyp");
  });

  test("upstream FAILED (lowercase status) -> job error with the Aidge error code", async () => {
    const res = await h.api("POST", "/api/translations/video", body({ videoUrl: "https://example.com/fail.mp4", capabilities: ["speech"] }));
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("error");
    expect(job.error).toEqual({ code: "VideoDownloadFailed", message: "Failed to download the video" });
    expect(job.result.upstreamStatus).toBe("failed");
  });

  test("transient poll failures (503) are retried", async () => {
    h.aidge.state.queryErrors = 2;
    const res = await h.api("POST", "/api/translations/video", body({ capabilities: ["visual"], targetLanguage: "uk" }));
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("done");
    expect(job.result.audioUrl).toBeUndefined();
    expect(job.estimatedCostUsd).toBe(0.3);
  });

  test("visual-only erase needs no target language", async () => {
    const res = await h.api("POST", "/api/translations/video", body({ capabilities: ["visual"], targetLanguage: undefined, eraseOnly: true }));
    expect(res.status).toBe(202);
    expect(res.data.request.params).toMatchObject({ Capabilities: '["visual"]', EraseOnly: "true" });
    expect(res.data.request.params.TargetLanguage).toBeUndefined();
    await waitForTranslation(h, res.data.id);
  });

  test.each([
    [{ videoUrl: "file:///tmp/a.mp4" }, "public http(s) URL"],
    [{ capabilities: [] }, "non-empty array"],
    [{ capabilities: ["audio"] }, "Unknown capability"],
    [{ targetLanguage: undefined }, "'targetLanguage' is required"],
    [{ capabilities: ["visual"], subtitleMode: "erase" }, "requires the speech capability"],
    [{ capabilities: ["speech"], eraseOnly: true }, "require the visual capability"],
    [{ subtitleMode: "blur" }, "must be \"erase\" or \"replace\""],
    [{ sourceLanguage: "ja" }, "Japanese is not supported as a source language for visual"],
    [{ capabilities: ["speech"], targetLanguage: "uk" }, "Ukrainian is not supported as a target language for speech"],
    [{ targetLanguage: "xx" }, "Unsupported video target language"],
    [{ sourceLanguage: "en", targetLanguage: "en", capabilities: ["speech"] }, "must differ"],
  ])("validation: %j -> 400", async (over, message) => {
    const res = await h.api("POST", "/api/translations/video", body(over));
    expect(res.status).toBe(400);
    expect(res.data.error).toContain(message);
  });

  test("restart resumes polling a submitted job", async () => {
    h.aidge.state.inProgressPolls = 1_000_000;
    const res = await h.api("POST", "/api/translations/video", body());
    // Wait until the task was submitted and polled at least once, then stop the app mid-polling.
    let taskId = "";
    for (const deadline = Date.now() + 5000; Date.now() < deadline; await Bun.sleep(20)) {
      taskId = (await h.api("GET", `/api/translations/${res.data.id}`)).data.upstreamTaskId ?? "";
      if (taskId && h.aidge.tasks.get(taskId)!.queries > 0) break;
    }
    expect(h.aidge.tasks.get(taskId)!.queries).toBeGreaterThan(0);
    const submissions = () => h.aidge.requests.filter((r) => r.action === "VideoTranslation").length;
    const submittedBefore = submissions();
    await h.restart();
    expect((await h.api("GET", `/api/translations/${res.data.id}`)).data.status).toBe("running");
    h.aidge.state.inProgressPolls = 0;
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("done");
    expect(job.upstreamTaskId).toBe(taskId);
    // Resumed with the stored TaskId: the video was not submitted (and billed) again.
    expect(submissions()).toBe(submittedBefore);
  });

  test("a job still unfinished after the maximum age fails with Timeout instead of polling forever", async () => {
    h.aidge.state.inProgressPolls = 1_000_000;
    const res = await h.api("POST", "/api/translations/video", body());
    // Backdate the job past MAX_VIDEO_JOB_AGE_MS (6 h); the next poll must give up.
    h.app.ctx.db.query("UPDATE translation_jobs SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 7 * 3_600_000).toISOString(), res.data.id);
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("error");
    expect(job.error.code).toBe("Timeout");
    h.aidge.state.inProgressPolls = 0;
  });

  test("a task that finished while the job was past the maximum age is still collected", async () => {
    h.aidge.state.inProgressPolls = 1_000_000;
    const res = await h.api("POST", "/api/translations/video", body());
    // No await between these two: the first query that sees the old job also sees the finished task,
    // as when the server was off while Aidge completed it.
    h.app.ctx.db.query("UPDATE translation_jobs SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 24 * 3_600_000).toISOString(), res.data.id);
    h.aidge.state.inProgressPolls = 0;
    const job = await waitForTranslation(h, res.data.id);
    expect(job.status).toBe("done");
    expect(job.result.videoUrl).toBe(`/files/translations/${job.id}/video.mp4`);
  });

  test("DELETE removes the job folder and stops polling", async () => {
    h.aidge.state.inProgressPolls = 1_000_000;
    const running = await h.api("POST", "/api/translations/video", body());
    expect((await h.api("DELETE", `/api/translations/${running.data.id}`)).data).toEqual({ deleted: true });
    expect(h.app.ctx.translationPolling.timers.has(running.data.id)).toBe(false);
    h.aidge.state.inProgressPolls = 0;

    const done = (await h.api("GET", "/api/translations?kind=video")).data.jobs.find((j: { result?: { videoUrl?: string } }) => j.result?.videoUrl);
    expect(existsSync(join(h.imagesDir, "translations", done.id, "video.mp4"))).toBe(true);
    await h.api("DELETE", `/api/translations/${done.id}`);
    expect(existsSync(join(h.imagesDir, "translations", done.id))).toBe(false);
  });

  test("no response ever contained the API key", () => {
    for (const text of h.responses) expect(text).not.toContain(MOCK_AIDGE_GOOD_KEY);
  });
});
