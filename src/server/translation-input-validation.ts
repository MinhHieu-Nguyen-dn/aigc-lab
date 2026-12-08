/**
 * Validates `POST /api/translations/{image,video}` bodies at the API boundary and maps them to
 * the normalised job input (camelCase, stored and shown) plus the Aidge RPC params (PascalCase, sent).
 * Every rejection is an HttpError 400 with a message fit for the UI.
 */
import type { AidgeParams } from "./aidge-request-builder.ts";
import {
  findLanguage, IMAGE_SOURCE_LANGUAGES, IMAGE_TARGET_LANGUAGES, VIDEO_CAPABILITIES, VIDEO_SOURCE_LANGUAGES,
  VIDEO_TARGET_LANGUAGES, type VideoCapability, type VideoLanguageOption,
} from "./aidge-languages.ts";
import { HttpError } from "./http-utils.ts";

export const MAX_GLOSSARY_CHARS = 2000;
const MAX_URL_CHARS = 2048;

/** Type aliases (not interfaces) so they stay assignable to the store's JSON record type. */
export type ImageTranslationInput = {
  imageUrl: string; sourceLanguage: string; targetLanguage: string; includingProductArea?: boolean;
  useImageEditor: boolean; translatingBrandInTheProduct?: boolean; glossary?: string;
};

export type VideoTranslationInput = {
  videoUrl: string; capabilities: VideoCapability[]; sourceLanguage: string; targetLanguage?: string;
  subtitleMode?: string; eraseOnly?: boolean; removeLogo?: boolean; enableQualityCheck?: boolean;
};

export interface ParsedTranslationBody<T> {
  input: T;
  params: AidgeParams;
}

function requireUrl(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `'${field}' must be a non-empty URL string`);
  const trimmed = value.trim();
  if (trimmed.length > MAX_URL_CHARS) throw new HttpError(400, `'${field}' must be at most ${MAX_URL_CHARS} characters`);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new HttpError(400, `'${field}' is not a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpError(400, `'${field}' must be a public http(s) URL (Aidge downloads it; data: and file URLs are not supported)`);
  }
  return trimmed;
}

function optionalBool(body: Record<string, unknown>, field: string): boolean | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new HttpError(400, `'${field}' must be a boolean`);
  return value;
}

function optionalString(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new HttpError(400, `'${field}' must be a string`);
  return value;
}

function requireCode(body: Record<string, unknown>, field: string, fallback?: string): string {
  const value = optionalString(body, field)?.trim() ?? fallback;
  if (!value) throw new HttpError(400, `'${field}' is required`);
  return value;
}

/** Hint appended to errors when the input URL can only be reached from this machine. */
export function publicUrlHint(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    const local = host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127\./.test(host) || host === "0.0.0.0";
    return local ? " Aidge downloads the input itself, so it needs a public URL (localhost/127.0.0.1 is not reachable from Aidge)." : "";
  } catch {
    return "";
  }
}

export function parseImageTranslationBody(body: Record<string, unknown>): ParsedTranslationBody<ImageTranslationInput> {
  const imageUrl = requireUrl(body, "imageUrl");
  const sourceLanguage = requireCode(body, "sourceLanguage");
  const targetLanguage = requireCode(body, "targetLanguage");
  if (!findLanguage(IMAGE_SOURCE_LANGUAGES, sourceLanguage)) throw new HttpError(400, `Unsupported image source language '${sourceLanguage}'`);
  if (!findLanguage(IMAGE_TARGET_LANGUAGES, targetLanguage)) throw new HttpError(400, `Unsupported image target language '${targetLanguage}'`);
  if (sourceLanguage === targetLanguage) throw new HttpError(400, "Target language must differ from the source language");
  const glossary = optionalString(body, "glossary");
  if (glossary !== undefined && glossary.length > MAX_GLOSSARY_CHARS) throw new HttpError(400, `'glossary' must be at most ${MAX_GLOSSARY_CHARS} characters`);
  const includingProductArea = optionalBool(body, "includingProductArea");
  const useImageEditor = optionalBool(body, "useImageEditor") ?? true;
  const translatingBrandInTheProduct = optionalBool(body, "translatingBrandInTheProduct");
  return {
    input: { imageUrl, sourceLanguage, targetLanguage, includingProductArea, useImageEditor, translatingBrandInTheProduct, glossary },
    params: {
      SourceLanguage: sourceLanguage, TargetLanguage: targetLanguage, ImageUrl: imageUrl,
      IncludingProductArea: includingProductArea, UseImageEditor: useImageEditor,
      TranslatingBrandInTheProduct: translatingBrandInTheProduct, Glossary: glossary,
    },
  };
}

function requireCapabilities(body: Record<string, unknown>): VideoCapability[] {
  const raw = body.capabilities;
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, "'capabilities' must be a non-empty array of \"speech\" and/or \"visual\"");
  const caps = new Set<VideoCapability>();
  for (const c of raw) {
    if (!VIDEO_CAPABILITIES.includes(c as VideoCapability)) throw new HttpError(400, `Unknown capability '${String(c)}'; use "speech" and/or "visual"`);
    caps.add(c as VideoCapability);
  }
  return VIDEO_CAPABILITIES.filter((c) => caps.has(c));
}

function requireVideoLanguage(list: VideoLanguageOption[], code: string, role: string, caps: VideoCapability[]): void {
  const lang = findLanguage(list, code);
  if (!lang) throw new HttpError(400, `Unsupported video ${role} language '${code}'`);
  const missing = caps.filter((c) => !lang.capabilities.includes(c));
  if (missing.length) throw new HttpError(400, `${lang.label} is not supported as a ${role} language for ${missing.join(" + ")} translation`);
}

export function parseVideoTranslationBody(body: Record<string, unknown>): ParsedTranslationBody<VideoTranslationInput> {
  const videoUrl = requireUrl(body, "videoUrl");
  const capabilities = requireCapabilities(body);
  const speech = capabilities.includes("speech");
  const visual = capabilities.includes("visual");
  const subtitleMode = optionalString(body, "subtitleMode");
  if (subtitleMode !== undefined && subtitleMode !== "erase" && subtitleMode !== "replace") throw new HttpError(400, "'subtitleMode' must be \"erase\" or \"replace\"");
  if (subtitleMode !== undefined && !speech) throw new HttpError(400, "'subtitleMode' requires the speech capability");
  const eraseOnly = optionalBool(body, "eraseOnly");
  const removeLogo = optionalBool(body, "removeLogo");
  const enableQualityCheck = optionalBool(body, "enableQualityCheck");
  if (!visual && (eraseOnly || removeLogo || enableQualityCheck)) {
    throw new HttpError(400, "'eraseOnly', 'removeLogo' and 'enableQualityCheck' require the visual capability");
  }
  const sourceLanguage = requireCode(body, "sourceLanguage", "zh");
  requireVideoLanguage(VIDEO_SOURCE_LANGUAGES, sourceLanguage, "source", capabilities);
  const targetLanguage = optionalString(body, "targetLanguage")?.trim();
  const targetOptional = !speech && eraseOnly === true;
  if (!targetLanguage && !targetOptional) throw new HttpError(400, "'targetLanguage' is required (except for visual-only erase)");
  if (targetLanguage) requireVideoLanguage(VIDEO_TARGET_LANGUAGES, targetLanguage, "target", capabilities);
  if (targetLanguage === sourceLanguage) throw new HttpError(400, "Source and target languages must differ");
  return {
    input: { videoUrl, capabilities, sourceLanguage, targetLanguage, subtitleMode, eraseOnly, removeLogo, enableQualityCheck },
    params: {
      VideoUrl: videoUrl, Capabilities: capabilities, SourceLanguage: sourceLanguage, TargetLanguage: targetLanguage,
      SubtitleMode: subtitleMode, EraseOnly: eraseOnly, RemoveLogo: removeLogo, EnableQualityCheck: enableQualityCheck,
    },
  };
}
