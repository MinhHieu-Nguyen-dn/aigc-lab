/**
 * Local video editing for the ad canvas, done with ffmpeg inside one run folder:
 *  - split: cuts segments out of a clip (re-encoded so every cut is frame accurate);
 *  - merge: normalises clips to the first clip's frame size (30 fps, yuv420p, 48 kHz stereo; silent
 *    audio when a clip has none, or the original clip's audio for an edited clip) and joins them with
 *    hard cuts or xfade/acrossfade transitions into one faststart MP4.
 * Outputs are written to a `.part` file and renamed, so a failed run never leaves a broken clip.
 */
import { renameSync, rmSync, statSync } from "node:fs";
import { HttpError, isRecord } from "./http-utils.ts";
import { enginePath, requireFileName, requireRunId, runFile } from "./canvas-paths.ts";
import { FFMPEG_TIMEOUT_MS, PROBE_TIMEOUT_MS, probeMedia, runFfmpeg, type MediaInfo } from "./canvas-ffmpeg-runner.ts";

const MP4 = /\.mp4$/i;
const MAX_SEGMENTS = 60;
const MAX_CLIPS = 60;
const FPS = 30;
export const XFADE_TRANSITIONS = ["fade", "dissolve", "fadeblack", "fadewhite", "smoothleft", "circleopen"];
const ENCODE_ARGS = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "mp4"];
/** One split/merge request may keep ffmpeg busy for at most this long in total. */
const EDIT_BUDGET_MS = FFMPEG_TIMEOUT_MS;

/**
 * Shared wall-clock budget for every ffmpeg/ffprobe step of one request: each step gets at most
 * its own timeout, and the request stops once the total is spent (a 60-segment split cannot
 * chain 60 full timeouts into hours of work).
 */
export function timeBudget(totalMs: number): () => number {
  const end = Date.now() + totalMs;
  return () => {
    const left = end - Date.now();
    if (left <= 0) throw new HttpError(504, `Video edit took longer than ${Math.round(totalMs / 1000)}s and was stopped`);
    return left;
  };
}

/** Only one split/merge runs at a time; a second concurrent request is refused instead of queued. */
let editRunning = false;
async function withEditSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (editRunning) throw new HttpError(409, "Another video edit is already running; wait for it to finish");
  editRunning = true;
  try {
    return await fn();
  } finally {
    editRunning = false;
  }
}

function existingFile(path: string, label: string): string {
  try {
    if (statSync(path).isFile()) return path;
  } catch {
    // reported below
  }
  throw new HttpError(404, `${label} not found in this run`);
}

/** Runs ffmpeg into `<target>.part`, then renames it into place. */
async function encodeTo(target: string, args: string[], timeoutMs: number): Promise<void> {
  const part = `${target}.part`;
  try {
    await runFfmpeg([...args, ...ENCODE_ARGS, part], timeoutMs);
    renameSync(part, target);
  } finally {
    rmSync(part, { force: true });
  }
}

const num = (v: unknown, field: string, min: number, max: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `'${field}' must be a number between ${min} and ${max}`);
  return n;
};

/** POST /canvas/local/split `{run, file, segments:[{start, duration, name}]}`. */
export function splitClip(imagesDir: string, body: Record<string, unknown>): Promise<{ ok: true; files: { name: string; path: string }[] }> {
  return withEditSlot(() => splitClipInner(imagesDir, body));
}

async function splitClipInner(imagesDir: string, body: Record<string, unknown>): Promise<{ ok: true; files: { name: string; path: string }[] }> {
  const run = requireRunId(body.run);
  const src = existingFile(runFile(imagesDir, run, requireFileName(body.file, "file", MP4)), "Source clip");
  if (!Array.isArray(body.segments) || !body.segments.length || body.segments.length > MAX_SEGMENTS) {
    throw new HttpError(400, `'segments' must be a list of 1 to ${MAX_SEGMENTS} segments`);
  }
  const segments = body.segments.map((s, i) => {
    if (!isRecord(s)) throw new HttpError(400, `'segments[${i}]' must be an object`);
    const name = requireFileName(s.name, `segments[${i}].name`, MP4);
    if (name === body.file) throw new HttpError(400, `'segments[${i}].name' must differ from the source clip`);
    return { start: num(s.start, `segments[${i}].start`, 0, 3600), duration: num(s.duration, `segments[${i}].duration`, 0.05, 600), name };
  });
  const budget = timeBudget(EDIT_BUDGET_MS);
  const files: { name: string; path: string }[] = [];
  for (const seg of segments) {
    await encodeTo(runFile(imagesDir, run, seg.name), ["-ss", seg.start.toFixed(3), "-i", src, "-t", seg.duration.toFixed(3)], Math.min(FFMPEG_TIMEOUT_MS, budget()));
    files.push({ name: seg.name, path: enginePath(run, seg.name) });
  }
  return { ok: true, files };
}

interface MergeClip {
  /** ffmpeg input index of the clip's video. */
  video: number;
  info: MediaInfo;
  audio: { input: number } | null;
}

export interface MergeResult {
  path: string;
  file: string;
  duration: number;
  width: number;
  height: number;
  bytes: number;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** POST /canvas/local/merge `{run, out, clips:[{file, audioFile?}], joins:['cut'|'fade'], transition, fade}`. */
export function mergeClips(imagesDir: string, body: Record<string, unknown>): Promise<MergeResult> {
  return withEditSlot(() => mergeClipsInner(imagesDir, body));
}

async function mergeClipsInner(imagesDir: string, body: Record<string, unknown>): Promise<MergeResult> {
  const run = requireRunId(body.run);
  const out = requireFileName(body.out, "out", MP4);
  if (!Array.isArray(body.clips) || !body.clips.length || body.clips.length > MAX_CLIPS) {
    throw new HttpError(400, `'clips' must be a list of 1 to ${MAX_CLIPS} clips`);
  }
  const joins = Array.isArray(body.joins) ? body.joins : [];
  const transition = typeof body.transition === "string" && XFADE_TRANSITIONS.includes(body.transition) ? body.transition : "fade";
  const fade = body.fade == null ? 0.5 : num(body.fade, "fade", 0.1, 3);

  const budget = timeBudget(EDIT_BUDGET_MS);
  const inputs: string[] = [];
  const clips: MergeClip[] = [];
  for (const [i, raw] of body.clips.entries()) {
    if (!isRecord(raw)) throw new HttpError(400, `'clips[${i}]' must be an object`);
    const file = requireFileName(raw.file, `clips[${i}].file`, MP4);
    if (file === out) throw new HttpError(400, "'out' must differ from every clip");
    const path = existingFile(runFile(imagesDir, run, file), `Clip ${file}`);
    const info = await probeMedia(path, Math.min(PROBE_TIMEOUT_MS, budget()));
    if (!info.width || !info.height || info.duration <= 0) throw new HttpError(400, `Clip ${file} has no video stream`);
    inputs.push("-i", path);
    const video = inputs.length / 2 - 1;
    let audio: MergeClip["audio"] = info.hasAudio ? { input: video } : null;
    if (raw.audioFile != null && raw.audioFile !== "") {
      const audioPath = existingFile(runFile(imagesDir, run, requireFileName(raw.audioFile, `clips[${i}].audioFile`, MP4)), "Audio source clip");
      if ((await probeMedia(audioPath, Math.min(PROBE_TIMEOUT_MS, budget()))).hasAudio) {
        inputs.push("-i", audioPath);
        audio = { input: inputs.length / 2 - 1 };
      }
    }
    clips.push({ video, info, audio });
  }

  const W = even(clips[0]!.info.width), H = even(clips[0]!.info.height);
  const filters: string[] = [];
  clips.forEach((c, i) => {
    const d = c.info.duration.toFixed(3);
    filters.push(`[${c.video}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p,trim=duration=${d},setpts=PTS-STARTPTS[v${i}]`);
    const aSrc = c.audio ? `[${c.audio.input}:a]` : "anullsrc=r=48000:cl=stereo,";
    filters.push(`${aSrc}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[a${i}]`);
  });
  let v = "v0", a = "a0", total = clips[0]!.info.duration;
  for (let i = 1; i < clips.length; i++) {
    const d = clips[i]!.info.duration;
    const useFade = joins[i - 1] === "fade" && fade < Math.min(total, d);
    if (useFade) {
      filters.push(`[${v}][v${i}]xfade=transition=${transition}:duration=${fade}:offset=${(total - fade).toFixed(3)}[xv${i}]`);
      filters.push(`[${a}][a${i}]acrossfade=d=${fade}[xa${i}]`);
      total += d - fade;
    } else {
      filters.push(`[${v}][${a}][v${i}][a${i}]concat=n=2:v=1:a=1[xv${i}][xa${i}]`);
      total += d;
    }
    v = `xv${i}`;
    a = `xa${i}`;
  }

  const target = runFile(imagesDir, run, out);
  await encodeTo(target, [...inputs, "-filter_complex", filters.join(";"), "-map", `[${v}]`, "-map", `[${a}]`, "-r", String(FPS)], Math.min(FFMPEG_TIMEOUT_MS, budget()));
  // The output is already written and renamed into place, so a spent budget must not turn the
  // finished merge into a 504. The final probe only reads the local file and keeps its own hard
  // timeout instead of drawing from the shared encode budget.
  const info = await probeMedia(target, PROBE_TIMEOUT_MS);
  return {
    path: enginePath(run, out), file: out,
    duration: Math.round(info.duration * 100) / 100, width: info.width, height: info.height, bytes: statSync(target).size,
  };
}
