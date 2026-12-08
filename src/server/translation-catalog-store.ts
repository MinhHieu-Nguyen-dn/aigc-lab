/**
 * Aidge translation models, persisted in the `settings` table under key `translation_catalog`.
 * An entry names the Aidge operation (`x-acs-action`) used for image or video translation. An added
 * operation must take the same parameters and answer in the same shape as the built-in one.
 * Validation and model resolution are pure so the Worker shares them.
 */
import type { Database } from "bun:sqlite";
import { HttpError, isRecord } from "./http-utils.ts";
import { DEFAULT_PROVIDER, parseProvider, type ModelProviderId } from "./model-providers.ts";

export const TRANSLATION_MODEL_KINDS = ["image", "video"] as const;
export type TranslationModelKind = (typeof TRANSLATION_MODEL_KINDS)[number];

export interface TranslationCatalogModel {
  key: string;
  label: string;
  provider: ModelProviderId;
  kind: TranslationModelKind;
  action: string;
  note?: string;
}

export interface TranslationCatalog {
  models: TranslationCatalogModel[];
}

export const DEFAULT_TRANSLATION_CATALOG: TranslationCatalog = {
  models: [
    { key: "image-translation-pro", label: "Image Translation Pro", provider: DEFAULT_PROVIDER, kind: "image", action: "ImageTranslationPro" },
    { key: "video-translation", label: "Video Translation", provider: DEFAULT_PROVIDER, kind: "video", action: "VideoTranslation" },
  ],
};

export const TRANSLATION_SETTINGS_KEY = "translation_catalog";
const MODEL_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
/** The action goes into a request header, so only plain operation names are accepted. */
const ACTION_RE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

function validateModel(raw: unknown, i: number): TranslationCatalogModel {
  const f = `models[${i}]`;
  if (!isRecord(raw)) throw new HttpError(400, `${f} must be an object`);
  const { key, label, kind, action, note } = raw;
  if (typeof key !== "string" || !MODEL_KEY_RE.test(key)) throw new HttpError(400, `${f}.key is invalid`);
  if (typeof label !== "string" || !label.trim() || label.length > 200) throw new HttpError(400, `${f}.label must be a non-empty string`);
  if (!TRANSLATION_MODEL_KINDS.includes(kind as TranslationModelKind)) {
    throw new HttpError(400, `${f}.kind must be one of: ${TRANSLATION_MODEL_KINDS.join(", ")}`);
  }
  if (typeof action !== "string" || !ACTION_RE.test(action.trim())) {
    throw new HttpError(400, `${f}.action must be an Aidge operation name (letters and digits, max 64)`);
  }
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 500)) {
    throw new HttpError(400, `${f}.note must be a string (max 500 chars)`);
  }
  return {
    key, label: label.trim(), provider: parseProvider(raw.provider, `${f}.provider`),
    kind: kind as TranslationModelKind, action: action.trim(),
    ...(typeof note === "string" && note.trim() ? { note: note.trim() } : {}),
  };
}

export function validateTranslationCatalog(input: unknown): TranslationCatalog {
  if (!isRecord(input)) throw new HttpError(400, "Translation catalog must be an object");
  if (!Array.isArray(input.models)) throw new HttpError(400, "'models' must be an array");
  const models = input.models.map(validateModel);
  if (new Set(models.map((m) => m.key)).size !== models.length) throw new HttpError(400, "Model keys must be unique");
  for (const kind of TRANSLATION_MODEL_KINDS) {
    if (!models.some((m) => m.kind === kind)) throw new HttpError(400, `Keep at least one ${kind} translation model`);
  }
  return { models };
}

/** The model a translation request asks for; without a `model` key, the first one of that kind. */
export function resolveTranslationModel(catalog: TranslationCatalog, kind: TranslationModelKind, requested: unknown): TranslationCatalogModel {
  const ofKind = catalog.models.filter((m) => m.kind === kind);
  if (requested === undefined || requested === null || requested === "") return ofKind[0]!;
  const found = ofKind.find((m) => m.key === requested);
  if (!found) throw new HttpError(400, `Unknown ${kind} translation model '${String(requested).slice(0, 64)}'`);
  return found;
}

export function getTranslationCatalog(db: Database): TranslationCatalog {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(TRANSLATION_SETTINGS_KEY);
  if (!row) return structuredClone(DEFAULT_TRANSLATION_CATALOG);
  try {
    return validateTranslationCatalog(JSON.parse(row.value));
  } catch {
    // A corrupt settings row should not brick the app; fall back to defaults.
    return structuredClone(DEFAULT_TRANSLATION_CATALOG);
  }
}

export function saveTranslationCatalog(db: Database, input: unknown): TranslationCatalog {
  const catalog = validateTranslationCatalog(input);
  db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    TRANSLATION_SETTINGS_KEY,
    JSON.stringify(catalog),
  );
  return catalog;
}
