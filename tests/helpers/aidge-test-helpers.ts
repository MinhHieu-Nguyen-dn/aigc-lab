/**
 * Aidge test helpers: an app harness plus an in-process mock Aidge server, saving the mock as the
 * Aidge endpoint, and waiting for a translation job to leave the "running" state.
 */
import { startMockAidge, MOCK_AIDGE_GOOD_KEY, type MockAidge, type MockAidgeOptions } from "../../scripts/mock-aidge.ts";
import { createHarness, type Harness } from "./test-harness.ts";

export { MOCK_AIDGE_GOOD_KEY };

export interface AidgeHarness extends Harness {
  aidge: MockAidge;
}

export async function createAidgeHarness(opts: MockAidgeOptions = {}): Promise<AidgeHarness> {
  const h = await createHarness();
  const aidge = startMockAidge({ port: 0, ...opts });
  const close = h.close.bind(h);
  return Object.assign(h, {
    aidge,
    async close() {
      await close();
      aidge.stop();
    },
  });
}

/** Saves the mock Aidge endpoint with the given key; returns the PUT response. */
export async function saveAidgeKey(h: AidgeHarness, apiKey = MOCK_AIDGE_GOOD_KEY) {
  return h.api("PUT", "/api/aidge/credentials", { endpoint: h.aidge.url, apiKey });
}

export async function waitForTranslation(h: Harness, id: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await h.api("GET", `/api/translations/${id}`);
    if (res.status !== 200) throw new Error(`GET translation ${id} -> ${res.status}`);
    if (res.data.status !== "running") return res.data;
    await Bun.sleep(20);
  }
  throw new Error(`Translation ${id} did not finish within ${timeoutMs}ms`);
}

/** Absolute path of a `/files/...` URL inside the harness images dir. */
export function filesPath(h: Harness, url: string): string {
  return `${h.imagesDir}/${decodeURIComponent(url.slice("/files/".length))}`;
}
