/** Shared per-app state passed to stores, runner and routes (no module-level singletons). */
import type { Database } from "bun:sqlite";

/** Server-side polling state for asynchronous Aidge translation jobs (video). */
export interface TranslationPollingState {
  /** Delay between two status queries of one job. */
  intervalMs: number;
  /** Scheduled next poll per job id; cleared on job delete and on app stop. */
  timers: Map<string, ReturnType<typeof setTimeout>>;
  /** Epoch ms of the first consecutive transient poll failure per job (reset on success). */
  failingSince: Map<string, number>;
  /** Set on app stop so in-flight polls do not schedule new timers. */
  stopped: boolean;
}

export interface AppContext {
  db: Database;
  /** Absolute path of the data directory (`./images` by default). */
  imagesDir: string;
  /** Absolute path of the static frontend directory (`./public`). */
  publicDir: string;
  /** In-flight background runs, awaited on shutdown and by tests. */
  pendingRuns: Set<Promise<void>>;
  translationPolling: TranslationPollingState;
}
