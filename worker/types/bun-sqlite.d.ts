/**
 * Ambient stub so shared src/server modules that import bun:sqlite types (db.ts, catalog
 * stores, app-context) typecheck under the Worker program. No Bun code runs in the Worker;
 * this module is never imported at runtime (esbuild erases the type-only chains).
 */
declare module "bun:sqlite" {
  export class Database {
    constructor(path: string, options?: { create?: boolean; strict?: boolean });
    query<T = unknown, P extends unknown[] = unknown[]>(sql: string): {
      get(...params: P): T | null;
      all(...params: P): T[];
      run(...params: P): unknown;
    };
    exec(sql: string): void;
    transaction<T>(fn: () => T): () => T;
    close(): void;
  }
}
