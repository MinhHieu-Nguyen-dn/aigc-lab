/**
 * Picks the video generation mode from a task's references (pure, no I/O):
 *   first_frame + last_frame -> kf2v, first_frame only -> i2v, any `ref` -> r2v, nothing -> t2v.
 * A last frame without a first frame, or frame slots mixed with @references, is a 400.
 */
import { HttpError } from "./http-utils.ts";
import type { VideoMode } from "./video-catalog-store.ts";

export type RefRole = "ref" | "first_frame" | "last_frame";

export function detectVideoMode(refs: readonly { role: RefRole }[]): VideoMode {
  const first = refs.some((r) => r.role === "first_frame");
  const last = refs.some((r) => r.role === "last_frame");
  const references = refs.some((r) => r.role === "ref");
  if ((first || last) && references) throw new HttpError(400, "Use either first/last frames or @references, not both");
  if (last && !first) throw new HttpError(400, "A last frame needs a first frame; add a first frame or remove the last frame");
  if (first && last) return "kf2v";
  if (first) return "i2v";
  if (references) return "r2v";
  return "t2v";
}
