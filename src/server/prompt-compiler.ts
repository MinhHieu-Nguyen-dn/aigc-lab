/**
 * Compiles a stored prompt containing chip tokens `{{ref:<refId>}}` into plain text.
 * Each chip becomes the ref template (default `image {n}`) with {n} = the ref's
 * current 1-based position, so reordering refs renumbers the compiled text.
 */
import { HttpError } from "./http-utils.ts";

/** Must stay identical to REF_TOKEN_RE in public/modules/prompt-chip-serialization.js. */
export const CHIP_RE = /\{\{ref:([A-Za-z0-9_-]+)\}\}/g;

export interface CompiledPrompt {
  text: string;
  /** Ref ids in current order (== order of {image} items in the request). */
  refOrder: string[];
}

export function compilePrompt(prompt: string, orderedRefIds: string[], template: string): CompiledPrompt {
  const position = new Map(orderedRefIds.map((id, i) => [id, i + 1]));
  const missing = new Set<string>();
  const text = prompt.replace(CHIP_RE, (_match, refId: string) => {
    const n = position.get(refId);
    if (n === undefined) {
      missing.add(refId);
      return "";
    }
    return template.split("{n}").join(String(n));
  });
  if (missing.size) {
    throw new HttpError(400, `Prompt references deleted reference image(s): ${[...missing].join(", ")}. Remove the chip(s) and try again.`);
  }
  return { text, refOrder: [...orderedRefIds] };
}

export interface VideoPromptRef {
  id: string;
  media: "image" | "video" | "audio";
  role: "ref" | "first_frame" | "last_frame";
}

/** Fallback chip text per media type when a video model defines no template. */
export const DEFAULT_VIDEO_REF_TEMPLATES = { image: "image {n}", video: "video {n}", audio: "audio {n}" } as const;

/**
 * Video variant: chips may only point at `role: "ref"` references, and {n} counts per media type
 * in ref order (image 1, video 1, image 2, ...), matching how video models number their media.
 */
export function compileVideoPrompt(
  prompt: string,
  orderedRefs: readonly VideoPromptRef[],
  templates: Partial<Record<VideoPromptRef["media"], string>> = {},
): string {
  const counters = { image: 0, video: 0, audio: 0 };
  const position = new Map<string, { media: VideoPromptRef["media"]; n: number }>();
  for (const ref of orderedRefs) if (ref.role === "ref") position.set(ref.id, { media: ref.media, n: ++counters[ref.media] });
  const frames = new Set(orderedRefs.filter((r) => r.role !== "ref").map((r) => r.id));
  const missing = new Set<string>();
  let frameChip = false;
  const text = prompt.replace(CHIP_RE, (_match, refId: string) => {
    const pos = position.get(refId);
    if (!pos) {
      if (frames.has(refId)) frameChip = true;
      else missing.add(refId);
      return "";
    }
    const template = templates[pos.media] ?? DEFAULT_VIDEO_REF_TEMPLATES[pos.media];
    return template.split("{n}").join(String(pos.n));
  });
  if (frameChip) throw new HttpError(400, "Prompt chips can only reference @references, not the first or last frame. Remove the chip and try again.");
  if (missing.size) {
    throw new HttpError(400, `Prompt references deleted reference(s): ${[...missing].join(", ")}. Remove the chip(s) and try again.`);
  }
  return text;
}
