/** Test-only binding injected by vitest.config.ts (merged into the generated Env shapes). */
interface Env {
  D1_MIGRATIONS: { name: string; queries: string[] }[];
}
declare namespace Cloudflare {
  interface Env {
    D1_MIGRATIONS: { name: string; queries: string[] }[];
  }
}

/** cloudflare:test env typing: the generated Env plus test bindings. */
declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}
