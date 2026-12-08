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

/** Server-side state for asynchronous Model Studio video tasks (one entry per run result). */
export interface VideoPollingState {
  /** Delay between two status queries of one upstream task. */
  intervalMs: number;
  /** Scheduled next poll per `${runId}/${modelKey}`; cleared on app stop. */
  timers: Map<string, ReturnType<typeof setTimeout>>;
  /** Epoch ms of the first consecutive transient poll failure per result (reset on success). */
  failingSince: Map<string, number>;
  /** Result id -> provider family while the result holds one of that family's concurrency slots. */
  activeSlots: Map<string, string>;
  /** Submissions waiting for a free slot, per family, in arrival order. */
  waiting: Map<string, { id: string; start: () => void }[]>;
  /** First backoff delay before resubmitting a create call answered with 429/5xx. */
  submitRetryBaseMs: number;
  /** Set on app stop so in-flight work does not schedule new timers or submissions. */
  stopped: boolean;
  /** Aborted on app stop: cancels in-flight reference uploads, submit backoffs and result downloads. */
  abort: AbortController;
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
  videoPolling: VideoPollingState;
}
