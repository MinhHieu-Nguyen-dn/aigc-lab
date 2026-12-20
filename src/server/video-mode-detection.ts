/**
 * Picks the video generation mode from a task's references and task type (pure, no I/O).
 * Task type `auto`:
 *   first_frame + last_frame -> kf2v, first_frame or last_frame alone -> i2v, any `ref` -> r2v, nothing -> t2v.
 *   (A last frame alone is only accepted by models with `supportsLastFrameOnly`; the planner checks that.)
 * Task type `edit`: rewrite a reference video (needs at least one reference video, no frame slots).
 * Task type `extend`: continue one reference video, or bridge two (1-2 reference videos and nothing else).
 * Frame slots mixed with @references are a 400.
 */
import { HttpError } from "./http-utils.ts";
import type { VideoMedia, VideoMode } from "./video-catalog-store.ts";
import type { VideoTaskType } from "./video-params-validation.ts";

export type RefRole = "ref" | "first_frame" | "last_frame";

export function detectVideoMode(refs: readonly { role: RefRole; media?: VideoMedia }[], taskType: VideoTaskType = "auto"): VideoMode {
  const first = refs.some((r) => r.role === "first_frame");
  const last = refs.some((r) => r.role === "last_frame");
  const references = refs.filter((r) => r.role === "ref");
  if ((first || last) && references.length) throw new HttpError(400, "Use either first/last frames or @references, not both");
  const videos = references.filter((r) => r.media === "video").length;
  if (taskType === "edit") {
    if (first || last || videos === 0) throw new HttpError(400, "Edit needs a reference video to edit (and no first/last frames)");
    return "edit";
  }
  if (taskType === "extend") {
    if (first || last || videos === 0 || videos > 2 || references.length !== videos) {
      throw new HttpError(400, "Extend takes one reference video to continue, or two to bridge, and no other references");
    }
    return "extend";
  }
  if (first && last) return "kf2v";
  if (first || last) return "i2v";
  if (references.length) return "r2v";
  return "t2v";
}
