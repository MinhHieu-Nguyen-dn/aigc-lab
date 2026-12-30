/**
 * Result metadata extraction for synchronous image generation (pure): image URLs from
 * output.choices and the varying seed/rewrite/usage fields. Shared by the Bun runner and
 * the Cloudflare Worker step engine.
 */
import { isRecord } from "./http-utils.ts";

/** Extracts image URLs from `output.choices[].message.content[].image`. */
export function extractImageUrls(output: unknown): string[] {
  if (!isRecord(output) || !Array.isArray(output.choices)) return [];
  const urls: string[] = [];
  for (const choice of output.choices) {
    const content = isRecord(choice) && isRecord(choice.message) ? choice.message.content : undefined;
    if (!Array.isArray(content)) continue;
    for (const item of content) if (isRecord(item) && typeof item.image === "string") urls.push(item.image);
  }
  return urls;
}

/** Optional response metadata; field names vary by model so several are checked. */
export function extractMeta(data: Record<string, unknown>) {
  const output = isRecord(data.output) ? data.output : {};
  const usage = isRecord(data.usage) ? data.usage : undefined;
  const pick = (...vals: unknown[]) => vals.find((v) => v !== undefined && v !== null);
  // Qwen Image 3.5 counts input and output images separately; earlier models report one image_count.
  const imageCount = pick(usage?.image_count, usage?.output_image_count);
  const seed = pick(output.seed, usage?.seed);
  const rewritten = pick(output.actual_prompt, output.rewritten_prompt, output.rewrite_prompt);
  return {
    usage: data.usage,
    seed: typeof seed === "number" ? seed : undefined,
    rewrittenPrompt: typeof rewritten === "string" ? rewritten : undefined,
    rewriteStatus: pick(output.rewrite_status, output.prompt_rewrite_status) as unknown,
    imageCount: typeof imageCount === "number" ? imageCount : undefined,
  };
}

