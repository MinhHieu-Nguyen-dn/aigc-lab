/**
 * Image + video catalogs in the D1 settings table. Validation and defaults are the shared
 * pure modules, so both deployments accept exactly the same catalog shapes.
 */
import { DEFAULT_CATALOG, validateCatalog, type Catalog } from "../../../src/server/catalog-store.ts";
import { validateVideoCatalog, type VideoCatalog } from "../../../src/server/video-catalog-store.ts";
import { DEFAULT_VIDEO_CATALOG } from "../../../src/server/video-catalog-defaults.ts";
import { first, run } from "../lib/d1.ts";
import type { WorkerContext } from "../context.ts";

async function readSetting<T>(ctx: WorkerContext, key: string, validate: (v: unknown) => T, fallback: () => T): Promise<T> {
  const row = await first<{ value: string }>(ctx.db, "SELECT value FROM settings WHERE key = ?", key);
  if (!row) return fallback();
  try {
    return validate(JSON.parse(row.value));
  } catch {
    return fallback();
  }
}

async function writeSetting(ctx: WorkerContext, key: string, value: unknown): Promise<void> {
  await run(ctx.db, "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, JSON.stringify(value));
}

export const getCatalog = (ctx: WorkerContext): Promise<Catalog> =>
  readSetting(ctx, "catalog", validateCatalog, () => structuredClone(DEFAULT_CATALOG));

export async function saveCatalog(ctx: WorkerContext, input: unknown): Promise<Catalog> {
  const catalog = validateCatalog(input);
  await writeSetting(ctx, "catalog", catalog);
  return catalog;
}

export const getVideoCatalog = (ctx: WorkerContext): Promise<VideoCatalog> =>
  readSetting(ctx, "video_catalog", validateVideoCatalog, () => structuredClone(DEFAULT_VIDEO_CATALOG));

export async function saveVideoCatalog(ctx: WorkerContext, input: unknown): Promise<VideoCatalog> {
  const catalog = validateVideoCatalog(input);
  await writeSetting(ctx, "video_catalog", catalog);
  return catalog;
}
