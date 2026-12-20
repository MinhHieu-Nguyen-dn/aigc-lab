/**
 * Optional per-model capability flags of the video catalog, added after catalogs were first saved.
 * Each flag has a conservative default when absent, so older saved catalogs keep working:
 *  - supportsSeed (default true), supportsPromptExtend (default: Wan family only)
 *  - concurrencyGroup / maxConcurrent: models in one group share an upstream queue (default: family limit)
 *  - inputPricePerSecond: price of reference-video input seconds when billed apart from output
 *  - supportsSmartDuration (duration -1), supportsLastFrame (return_last_frame),
 *    supportsLastFrameOnly (a last frame without a first frame), supportsMov (output_format mov)
 * A stored model whose key matches a default model is upgraded once from that default: it gains the
 * flags, fields and modes it lacks (and, for the models listed in REF_UPGRADE_KEYS, the new ref
 * limits and templates). The upgrade stamps `defaultsVersion`, so later saves keep what the user
 * set or cleared in the registry instead of refilling it.
 */
import { HttpError } from "./http-utils.ts";
import type { PricePerSecond, VideoCatalogModel, VideoMode } from "./video-catalog-store.ts";

export const VIDEO_MODEL_FLAGS = [
  "supportsSeed", "supportsPromptExtend", "supportsSmartDuration", "supportsLastFrame", "supportsLastFrameOnly", "supportsMov",
] as const;
export type VideoModelFlag = (typeof VIDEO_MODEL_FLAGS)[number];

export interface VideoModelOptionalFields extends Partial<Record<VideoModelFlag, boolean>> {
  concurrencyGroup?: string;
  maxConcurrent?: number;
  inputPricePerSecond?: PricePerSecond;
  /** Catalog-defaults upgrade already applied to this stored model (see fillFromDefault). */
  defaultsVersion?: number;
}

/** Bump when a default model gains fields that saved catalogs should pick up once. */
export const CATALOG_DEFAULTS_VERSION = 1;
/** Default models whose ref limits and chip templates changed in the upgrade to version 1. */
const REF_UPGRADE_KEYS = ["happywan", "happywan-prime"];

const GROUP_RE = /^[A-Za-z0-9._-]{1,64}$/;
/** Modes added after the first catalog release; stored models gain them from their default. */
const LATER_MODES: VideoMode[] = ["edit", "extend"];

export function validateOptionalFields(
  raw: Record<string, unknown>, f: string, priceTable: (value: unknown, field: string) => PricePerSecond,
): VideoModelOptionalFields {
  const out: VideoModelOptionalFields = {};
  for (const flag of VIDEO_MODEL_FLAGS) {
    if (raw[flag] === undefined || raw[flag] === null) continue;
    if (typeof raw[flag] !== "boolean") throw new HttpError(400, `${f}.${flag} must be boolean`);
    out[flag] = raw[flag] as boolean;
  }
  if (raw.concurrencyGroup !== undefined && raw.concurrencyGroup !== null && raw.concurrencyGroup !== "") {
    if (typeof raw.concurrencyGroup !== "string" || !GROUP_RE.test(raw.concurrencyGroup)) {
      throw new HttpError(400, `${f}.concurrencyGroup must be 1-64 letters, digits, '.', '_' or '-'`);
    }
    out.concurrencyGroup = raw.concurrencyGroup;
  }
  if (raw.maxConcurrent !== undefined && raw.maxConcurrent !== null) {
    const n = raw.maxConcurrent;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 50) throw new HttpError(400, `${f}.maxConcurrent must be an integer 1..50`);
    out.maxConcurrent = n;
  }
  if (raw.inputPricePerSecond !== undefined && raw.inputPricePerSecond !== null) {
    out.inputPricePerSecond = priceTable(raw.inputPricePerSecond, `${f}.inputPricePerSecond`);
  }
  if (raw.defaultsVersion !== undefined && raw.defaultsVersion !== null) {
    const v = raw.defaultsVersion;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 1000) throw new HttpError(400, `${f}.defaultsVersion must be an integer 0..1000`);
    out.defaultsVersion = v;
  }
  return out;
}

/**
 * Upgrades a stored model once from the same-key default: fills optional fields and later modes it
 * lacks, raises listed models' ref limits and templates, then stamps CATALOG_DEFAULTS_VERSION.
 * A model already stamped is returned as is, so registry edits (including clears) stick.
 */
export function fillFromDefault(model: VideoCatalogModel, defaults: readonly VideoCatalogModel[]): VideoCatalogModel {
  const base = defaults.find((d) => d.key === model.key && d.family === model.family);
  if (!base || (model.defaultsVersion ?? 0) >= CATALOG_DEFAULTS_VERSION) return model;
  const next: VideoCatalogModel = { ...model, modes: { ...model.modes }, defaultsVersion: CATALOG_DEFAULTS_VERSION };
  if (REF_UPGRADE_KEYS.includes(model.key)) {
    next.maxRefs = { ...model.maxRefs };
    for (const media of Object.keys(base.maxRefs) as (keyof typeof base.maxRefs)[]) {
      next.maxRefs[media] = Math.max(model.maxRefs[media] ?? 0, base.maxRefs[media]);
    }
    if (base.refTemplates) next.refTemplates = { ...base.refTemplates };
  }
  for (const mode of LATER_MODES) if (!next.modes[mode] && base.modes[mode]) next.modes[mode] = base.modes[mode];
  for (const flag of VIDEO_MODEL_FLAGS) if (next[flag] === undefined && base[flag] !== undefined) next[flag] = base[flag];
  if (next.concurrencyGroup === undefined && base.concurrencyGroup !== undefined) next.concurrencyGroup = base.concurrencyGroup;
  if (next.maxConcurrent === undefined && base.maxConcurrent !== undefined) next.maxConcurrent = base.maxConcurrent;
  if (next.inputPricePerSecond === undefined && base.inputPricePerSecond) next.inputPricePerSecond = { ...base.inputPricePerSecond };
  return next;
}

/** Effective capability values with their defaults applied. */
export const supportsSeed = (m: VideoCatalogModel) => m.supportsSeed ?? true;
export const supportsPromptExtend = (m: VideoCatalogModel) => m.supportsPromptExtend ?? m.family === "wan";

/** Most image refs a request may carry as inline base64 data URIs; above it they go through OSS upload. */
export const MAX_INLINE_IMAGE_REFS = 10;
/**
 * Wan-family image refs are inlined as data URIs, except for models that accept more than
 * MAX_INLINE_IMAGE_REFS images (HappyWan takes 50): dozens of base64 images would exceed the
 * Worker's 128 MB memory and bloat the request, so those models upload every ref to OSS.
 */
export const inlinesImageRefs = (m: VideoCatalogModel) => m.family === "wan" && m.maxRefs.image <= MAX_INLINE_IMAGE_REFS;
