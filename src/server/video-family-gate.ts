/**
 * Per-queue concurrency gate for video tasks. Model Studio limits concurrent tasks per key and
 * provider family (PixVerse 5, Vidu 5; Wan is console-configured, 5 assumed); a model may name its own
 * `concurrencyGroup` / `maxConcurrent` (HappyWan: one shared queue, 1 task). A result holds a slot from
 * submit until its upstream task is terminal. Results waiting for a slot stay `pending`.
 */
import type { AppContext } from "./app-context.ts";
import type { VideoCatalogModel, VideoFamily } from "./video-catalog-store.ts";

export const FAMILY_CONCURRENCY: Record<VideoFamily, number> = { wan: 5, pixverse: 5, vidu: 5 };

/** Queue name a model's tasks count against: its concurrency group, else its family. */
export function concurrencyGroupOf(model: Pick<VideoCatalogModel, "family" | "concurrencyGroup">): string {
  return model.concurrencyGroup ?? model.family;
}

/** How many tasks of the model's queue may run at once. */
export function concurrencyLimitOf(model: Pick<VideoCatalogModel, "family" | "concurrencyGroup" | "maxConcurrent">): number {
  return model.maxConcurrent ?? FAMILY_CONCURRENCY[model.family];
}

function activeCount(ctx: AppContext, family: string): number {
  let n = 0;
  for (const f of ctx.videoPolling.activeSlots.values()) if (f === family) n++;
  return n;
}

/** Runs `start` now when the model's queue has a free slot, otherwise queues it until one is released. */
export function acquireSlot(ctx: AppContext, model: VideoCatalogModel, id: string, start: () => void): void {
  const state = ctx.videoPolling;
  if (state.stopped) return;
  const family = concurrencyGroupOf(model);
  if (activeCount(ctx, family) < concurrencyLimitOf(model)) {
    state.activeSlots.set(id, family);
    start();
    return;
  }
  const queue = state.waiting.get(family) ?? [];
  queue.push({ id, start });
  state.waiting.set(family, queue);
}

/** Resumed tasks are already running upstream, so they take a slot without waiting. */
export function holdSlot(ctx: AppContext, group: string, id: string): void {
  ctx.videoPolling.activeSlots.set(id, group);
}

/** Frees the result's slot (no-op when it holds none) and starts the next waiting submission. */
export function releaseSlot(ctx: AppContext, id: string): void {
  const state = ctx.videoPolling;
  const family = state.activeSlots.get(id);
  if (!family) return;
  state.activeSlots.delete(id);
  if (state.stopped) return;
  const next = state.waiting.get(family)?.shift();
  if (next) {
    state.activeSlots.set(next.id, family);
    next.start();
  }
}
