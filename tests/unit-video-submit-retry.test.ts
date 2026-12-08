/** Unit tests: which video create failures are retried, the bounded backoff window and create-timeout wording. */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  createVideoTask, isRetryableSubmit, queryVideoTask, submitErrorMessage, submitRetryDelayMs,
  SUBMIT_MAX_ATTEMPTS, SUBMIT_RETRY_BASE_MS, SUBMIT_RETRY_MAX_DELAY_MS, SUBMIT_RETRY_WINDOW_MS, type VideoCallOutcome,
} from "../src/server/video-task-client.ts";

const failed = (httpStatus: number | undefined, extra: Partial<VideoCallOutcome> = {}): VideoCallOutcome => ({
  ok: false, httpStatus, latencyMs: 1, transient: true, error: "boom", ...extra,
});

describe("video submit retry policy", () => {
  test("only 429 and 5xx responses are retried", () => {
    for (const status of [429, 500, 502, 503, 504]) expect(isRetryableSubmit(failed(status))).toBe(true);
    for (const status of [400, 401, 403, 404, 200, undefined]) expect(isRetryableSubmit(failed(status))).toBe(false);
    expect(isRetryableSubmit(failed(undefined, { timedOut: true }))).toBe(false);
  });

  test("delays double up to the cap and stop at the attempt limit and the time window", () => {
    const delays = [1, 2, 3, 4, 5].map((attempts) => submitRetryDelayMs(failed(429), attempts, 0));
    expect(delays).toEqual([1, 2, 4, 8, 16].map((n) => Math.min(SUBMIT_RETRY_BASE_MS * n, SUBMIT_RETRY_MAX_DELAY_MS)));
    expect(submitRetryDelayMs(failed(429), SUBMIT_MAX_ATTEMPTS, 0)).toBeNull();
    expect(submitRetryDelayMs(failed(429), 1, SUBMIT_RETRY_WINDOW_MS - SUBMIT_RETRY_BASE_MS)).toBe(SUBMIT_RETRY_BASE_MS);
    expect(submitRetryDelayMs(failed(429), 1, SUBMIT_RETRY_WINDOW_MS - SUBMIT_RETRY_BASE_MS + 1)).toBeNull();
    expect(submitRetryDelayMs(failed(400), 1, 0)).toBeNull();
  });

  test("the error says how many attempts were made only when retries happened", () => {
    expect(submitErrorMessage(failed(503), 1)).toBe("boom");
    expect(submitErrorMessage(failed(503), 3)).toBe("boom (gave up after 3 attempts)");
    expect(submitErrorMessage(failed(400), 3)).toBe("boom");
  });
});

describe("video create timeout", () => {
  let restore = () => {};
  afterEach(() => restore());
  const timeOutEveryRequest = () => {
    const spy = spyOn(globalThis, "fetch").mockImplementation((() =>
      Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))) as unknown as typeof fetch);
    restore = () => spy.mockRestore();
  };

  test("a timed-out create says the task may exist upstream and is not retried", async () => {
    timeOutEveryRequest();
    const outcome = await createVideoTask("http://127.0.0.1:9/api/v1", "sk-test-key", { model: "m", input: { prompt: "x" }, parameters: {} }, false);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("may have been created upstream; check Model Studio console");
    expect(isRetryableSubmit(outcome)).toBe(false);
  });

  test("a timed-out status query keeps its plain message", async () => {
    timeOutEveryRequest();
    const outcome = await queryVideoTask("http://127.0.0.1:9/api/v1", "sk-test-key", "t1");
    expect(outcome.error).toBe("Network error: Request timed out");
  });
});
