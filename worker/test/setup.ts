/// <reference types="@cloudflare/vitest-pool-workers" />
import { applyD1Migrations, env } from "cloudflare:test";

// Apply the ported schema to the local D1 before every test file.
await applyD1Migrations(env.DB, env.D1_MIGRATIONS);
