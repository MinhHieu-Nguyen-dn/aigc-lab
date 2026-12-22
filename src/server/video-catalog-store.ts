/**
 * Video model catalog, persisted in the `settings` table under key `video_catalog`.
 * Separate from the image catalog because video models price per second and expose
 * per-mode API model ids. A corrupt row falls back to the defaults (video-catalog-defaults.ts).
 */
import type { Database } from "bun:sqlite";
import { HttpError, isRecord } from "./http-utils.ts";
import { parseProvider, type ModelProviderId } from "./model-providers.ts";
import { DEFAULT_VIDEO_CATALOG } from "./video-catalog-defaults.ts";
import { fillFromDefault, validateOptionalFields, type VideoModelOptionalFields } from "./video-catalog-optional-fields.ts";

/** edit / extend are reference_task_type requests (HappyWan): edit a reference video, or extend/bridge clips. */
export const VIDEO_MODES = ["t2v", "i2v", "kf2v", "r2v", "edit", "extend"] as const;
export const VIDEO_FAMILIES = ["wan", "pixverse", "vidu"] as const;
export const VIDEO_MEDIA = ["image", "video", "audio"] as const;
export const VIDEO_RESOLUTIONS = ["360P", "480P", "540P", "720P", "1080P"] as const;
export const VIDEO_ASPECT_RATIOS = ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
export const MAX_VIDEO_DURATION = 45;
/** Upper bound of reference slots per media type (HappyWan: 50 images, 10 videos, 10 audio clips). */
export const MAX_MODEL_REFS = 50;
/** Duration value that lets the model pick the length (HappyWan "smart" duration). */
export const SMART_DURATION = -1;

export type VideoMode = (typeof VIDEO_MODES)[number];
export type VideoFamily = (typeof VIDEO_FAMILIES)[number];
export type VideoMedia = (typeof VIDEO_MEDIA)[number];
export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number];
export type VideoAspectRatio = (typeof VIDEO_ASPECT_RATIOS)[number];

/** USD per output second, keyed by resolution (only the resolutions a model offers). */
export type PricePerSecond = Partial<Record<VideoResolution, number>>;

export interface VideoCatalogModel extends VideoModelOptionalFields {
  key: string;
  label: string;
  provider: ModelProviderId;
  family: VideoFamily;
  /** API model id per supported mode. */
  modes: Partial<Record<VideoMode, string>>;
  pricePerSecond: PricePerSecond;
  /** Price per second when audio is generated; falls back to `pricePerSecond`. */
  audioPricePerSecond?: PricePerSecond;
  resolutions: VideoResolution[];
  durations: { min: number; max: number };
  aspectRatios: VideoAspectRatio[];
  /** Upper bound of `role: "ref"` references per media type. */
  maxRefs: Record<VideoMedia, number>;
  supportsAudio: boolean;
  supportsNegativePrompt: boolean;
  /** Prompt text for a chip per media type, `{n}` = 1-based position within that media type. */
  refTemplates?: Partial<Record<VideoMedia, string>>;
  unreleased?: boolean;
  note?: string;
}

export interface VideoCatalog {
  models: VideoCatalogModel[];
}

const SETTINGS_KEY = "video_catalog";
const MODEL_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function getVideoCatalog(db: Database): VideoCatalog {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(SETTINGS_KEY);
  if (!row) return structuredClone(DEFAULT_VIDEO_CATALOG);
  try {
    return validateVideoCatalog(JSON.parse(row.value));
  } catch {
    // A corrupt settings row should not brick the app; fall back to defaults.
    return structuredClone(DEFAULT_VIDEO_CATALOG);
  }
}

export function saveVideoCatalog(db: Database, input: unknown): VideoCatalog {
  const catalog = validateVideoCatalog(input);
  db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    SETTINGS_KEY,
    JSON.stringify(catalog),
  );
  return catalog;
}

function subsetOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => !allowed.includes(v as T))) {
    throw new HttpError(400, `${field} must be a non-empty array of: ${allowed.join(", ")}`);
  }
  return [...new Set(value as T[])];
}

function priceTable(value: unknown, field: string): PricePerSecond {
  if (!isRecord(value)) throw new HttpError(400, `${field} must be an object keyed by resolution`);
  const out: PricePerSecond = {};
  for (const [res, price] of Object.entries(value)) {
    if (!VIDEO_RESOLUTIONS.includes(res as VideoResolution)) throw new HttpError(400, `${field} has unknown resolution '${res}'`);
    if (typeof price !== "number" || !Number.isFinite(price) || price < 0) throw new HttpError(400, `${field}.${res} must be a number >= 0`);
    out[res as VideoResolution] = price;
  }
  return out;
}

function intIn(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `${field} must be an integer ${min}..${max}`);
  }
  return value;
}

function validateModes(value: unknown, field: string): Partial<Record<VideoMode, string>> {
  if (!isRecord(value)) throw new HttpError(400, `${field} must be an object`);
  const modes: Partial<Record<VideoMode, string>> = {};
  for (const [mode, apiModel] of Object.entries(value)) {
    if (!VIDEO_MODES.includes(mode as VideoMode)) throw new HttpError(400, `${field} has unknown mode '${mode}'`);
    if (typeof apiModel !== "string" || !apiModel.trim() || apiModel.length > 128) throw new HttpError(400, `${field}.${mode} must be a non-empty API model id`);
    modes[mode as VideoMode] = apiModel.trim();
  }
  if (!Object.keys(modes).length) throw new HttpError(400, `${field} must define at least one mode`);
  return modes;
}

function validateTemplates(value: unknown, field: string): Partial<Record<VideoMedia, string>> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw new HttpError(400, `${field} must be an object`);
  const out: Partial<Record<VideoMedia, string>> = {};
  for (const [media, template] of Object.entries(value)) {
    if (!VIDEO_MEDIA.includes(media as VideoMedia)) throw new HttpError(400, `${field} has unknown media '${media}'`);
    if (typeof template !== "string" || !template.includes("{n}") || template.length > 200) {
      throw new HttpError(400, `${field}.${media} must be a string containing {n} (max 200 chars)`);
    }
    out[media as VideoMedia] = template;
  }
  return out;
}

function validateModel(raw: unknown, i: number): VideoCatalogModel {
  const f = `models[${i}]`;
  if (!isRecord(raw)) throw new HttpError(400, `${f} must be an object`);
  if (typeof raw.key !== "string" || !MODEL_KEY_RE.test(raw.key)) throw new HttpError(400, `${f}.key is invalid`);
  if (typeof raw.label !== "string" || !raw.label.trim() || raw.label.length > 200) throw new HttpError(400, `${f}.label must be a non-empty string`);
  if (!VIDEO_FAMILIES.includes(raw.family as VideoFamily)) throw new HttpError(400, `${f}.family must be one of: ${VIDEO_FAMILIES.join(", ")}`);
  const durations = isRecord(raw.durations) ? raw.durations : null;
  if (!durations) throw new HttpError(400, `${f}.durations must be {min, max}`);
  const min = intIn(durations.min, 1, MAX_VIDEO_DURATION, `${f}.durations.min`);
  const max = intIn(durations.max, min, MAX_VIDEO_DURATION, `${f}.durations.max`);
  const maxRefs = isRecord(raw.maxRefs) ? raw.maxRefs : null;
  if (!maxRefs) throw new HttpError(400, `${f}.maxRefs must be {image, video, audio}`);
  for (const flag of ["supportsAudio", "supportsNegativePrompt"] as const) {
    if (typeof raw[flag] !== "boolean") throw new HttpError(400, `${f}.${flag} must be boolean`);
  }
  if (raw.unreleased !== undefined && typeof raw.unreleased !== "boolean") throw new HttpError(400, `${f}.unreleased must be boolean`);
  if (raw.note !== undefined && (typeof raw.note !== "string" || raw.note.length > 500)) throw new HttpError(400, `${f}.note must be a string (max 500 chars)`);
  const refTemplates = validateTemplates(raw.refTemplates, `${f}.refTemplates`);
  const refLimits = {
    image: intIn(maxRefs.image, 0, MAX_MODEL_REFS, `${f}.maxRefs.image`),
    video: intIn(maxRefs.video, 0, MAX_MODEL_REFS, `${f}.maxRefs.video`),
    audio: intIn(maxRefs.audio, 0, MAX_MODEL_REFS, `${f}.maxRefs.audio`),
  };
  // Only Wan requests can carry reference video/audio; other families would send them as images.
  if (raw.family !== "wan" && (refLimits.video > 0 || refLimits.audio > 0)) {
    throw new HttpError(400, `${f}.maxRefs.video and .audio must be 0 for the ${raw.family} family (image references only)`);
  }
  return {
    key: raw.key, label: raw.label.trim(), provider: parseProvider(raw.provider, `${f}.provider`), family: raw.family as VideoFamily,
    modes: validateModes(raw.modes, `${f}.modes`),
    pricePerSecond: priceTable(raw.pricePerSecond, `${f}.pricePerSecond`),
    ...(raw.audioPricePerSecond !== undefined && raw.audioPricePerSecond !== null
      ? { audioPricePerSecond: priceTable(raw.audioPricePerSecond, `${f}.audioPricePerSecond`) } : {}),
    resolutions: subsetOf(raw.resolutions, VIDEO_RESOLUTIONS, `${f}.resolutions`),
    durations: { min, max },
    aspectRatios: subsetOf(raw.aspectRatios, VIDEO_ASPECT_RATIOS, `${f}.aspectRatios`),
    maxRefs: refLimits,
    supportsAudio: raw.supportsAudio as boolean,
    supportsNegativePrompt: raw.supportsNegativePrompt as boolean,
    ...(refTemplates ? { refTemplates } : {}),
    ...validateOptionalFields(raw, f, priceTable),
    ...(raw.unreleased ? { unreleased: true } : {}),
    ...(typeof raw.note === "string" && raw.note.trim() ? { note: raw.note.trim() } : {}),
  };
}

export function validateVideoCatalog(input: unknown): VideoCatalog {
  if (!isRecord(input)) throw new HttpError(400, "Video catalog must be an object");
  if (!Array.isArray(input.models) || input.models.length === 0) throw new HttpError(400, "'models' must be a non-empty array");
  const models = input.models.map((raw, i) => fillFromDefault(validateModel(raw, i), DEFAULT_VIDEO_CATALOG.models));
  if (new Set(models.map((m) => m.key)).size !== models.length) throw new HttpError(400, "Model keys must be unique");
  return { models };
}
