import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

// Runtime tests against the real workerd runtime with local D1/R2/assets bindings.
// Upstream model/Aidge calls are mocked with fetchMock — tests never hit paid APIs.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          D1_MIGRATIONS: migrations,
          ACCESS_PASSWORD: "test-password",
          MODEL_STUDIO_ENDPOINT: "https://mock.modelstudio/api/v1",
          MODEL_STUDIO_API_KEY: "sk-test-key",
          AIDGE_ENDPOINT: "https://mock.aidge",
          AIDGE_API_KEY: "aidge-test-key",
          AIDGE_AUTH_MODE: "authorization-bearer",
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
