/**
 * Language codes supported by Aidge ImageTranslationPro and VideoTranslation, with English labels.
 * Video languages carry the capabilities ("speech" / "visual") they are supported for.
 */

export type VideoCapability = "speech" | "visual";
export const VIDEO_CAPABILITIES: readonly VideoCapability[] = ["speech", "visual"];

export interface LanguageOption {
  code: string;
  label: string;
}

export interface VideoLanguageOption extends LanguageOption {
  capabilities: VideoCapability[];
}

const LABELS: Record<string, string> = {
  auto: "Auto-detect", zh: "Chinese (Simplified)", "zh-tw": "Chinese (Traditional)", en: "English", ja: "Japanese",
  ko: "Korean", th: "Thai", vi: "Vietnamese", id: "Indonesian", ms: "Malay", ar: "Arabic", de: "German", fr: "French",
  es: "Spanish", ru: "Russian", pt: "Portuguese", "pt-pt": "Portuguese (Portugal)", it: "Italian", nl: "Dutch",
  pl: "Polish", tr: "Turkish", hi: "Hindi", bn: "Bengali", my: "Burmese", si: "Sinhala", ur: "Urdu", yue: "Cantonese",
  tl: "Filipino (Tagalog)", uk: "Ukrainian", sichuan: "Sichuanese", dongbei: "Northeastern Mandarin (Dongbei)",
  tianjin: "Tianjin dialect", shaanxi: "Shaanxi dialect",
};

const IMAGE_LANGS = [
  "zh", "zh-tw", "en", "ja", "ko", "th", "vi", "id", "ms", "ar", "de", "fr", "es", "ru", "pt", "pt-pt", "it", "nl", "pl",
  "tr", "hi", "bn", "my", "si", "ur", "yue",
];

const BOTH: VideoCapability[] = ["speech", "visual"];
const SPEECH: VideoCapability[] = ["speech"];
const VISUAL: VideoCapability[] = ["visual"];

const VIDEO_SOURCE: Array<[string[], VideoCapability[]]> = [
  [["zh", "en"], BOTH],
  [["ja", "ko", "yue", "de", "fr", "es", "pt", "ru", "tr"], SPEECH],
];

const VIDEO_TARGET: Array<[string[], VideoCapability[]]> = [
  [["en", "ja", "ko", "ar", "de", "es", "fr", "id", "ms", "pt", "ru", "th", "tr", "vi", "zh"], BOTH],
  [["hi", "it", "nl", "pl", "tl", "uk", "ur", "bn"], VISUAL],
  [["zh-tw", "yue", "sichuan", "dongbei", "tianjin", "shaanxi"], SPEECH],
];

const option = (code: string): LanguageOption => ({ code, label: LABELS[code] ?? code });

function videoOptions(groups: Array<[string[], VideoCapability[]]>): VideoLanguageOption[] {
  return groups.flatMap(([codes, capabilities]) => codes.map((code) => ({ ...option(code), capabilities: [...capabilities] })));
}

export const IMAGE_SOURCE_LANGUAGES: LanguageOption[] = [option("auto"), ...IMAGE_LANGS.map(option)];
export const IMAGE_TARGET_LANGUAGES: LanguageOption[] = IMAGE_LANGS.map(option);
export const VIDEO_SOURCE_LANGUAGES: VideoLanguageOption[] = videoOptions(VIDEO_SOURCE);
export const VIDEO_TARGET_LANGUAGES: VideoLanguageOption[] = videoOptions(VIDEO_TARGET);

/** Payload of `GET /api/aidge/languages`. */
export function languageCatalog() {
  return {
    image: { source: IMAGE_SOURCE_LANGUAGES, target: IMAGE_TARGET_LANGUAGES },
    video: { source: VIDEO_SOURCE_LANGUAGES, target: VIDEO_TARGET_LANGUAGES },
  };
}

export function findLanguage<T extends LanguageOption>(list: T[], code: string): T | undefined {
  return list.find((l) => l.code === code);
}
