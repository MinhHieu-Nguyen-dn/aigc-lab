import { defineWorkersConfig, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

const migrations = await readD1Migrations("./migrations");

// Runtime tests against workerd with local D1/R2/assets bindings. Upstream model/Aidge
// calls are mocked with fetchMock — tests never hit paid APIs. The test workerd bundled
// with the pool is older than the deploy compatibility date, so tests pin the newest
// date that local runtime supports (the app uses no date-gated features).
export default defineWorkersConfig({
  test: {
    setupFiles: ["./test/setup.ts"],
    poolOptions: {
      workers: {
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          compatibilityDate: "2025-12-17",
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
      },
    },
  },
});
