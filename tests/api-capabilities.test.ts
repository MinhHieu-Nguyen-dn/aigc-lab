/** GET /api/capabilities reports the Bun deployment's server-driven run mode. */
import { expect, test } from "bun:test";
import { createHarness } from "./helpers/test-harness.ts";

test("capabilities describe the local Bun deployment", async () => {
  const h = await createHarness();
  try {
    const res = await h.api("GET", "/api/capabilities");
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ deployment: "bun", runDriver: "server", credentialsManaged: false, historyZip: "server", refUpload: "multipart", translationUpload: false, slowDownEdit: true });
  } finally {
    await h.close();
  }
});
