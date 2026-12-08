/**
 * ffmpeg / ffprobe for the ad canvas. Both are looked up on PATH and always spawned with an
 * argument array (never a shell string) and a hard timeout; a run that exceeds it is killed.
 * stderr is kept short so error messages stay readable.
 */
import { HttpError } from "./http-utils.ts";

const VERSION_TIMEOUT_MS = 10_000;
export const PROBE_TIMEOUT_MS = 30_000;
export const FFMPEG_TIMEOUT_MS = 10 * 60_000;

interface ProcResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

async function runProcess(cmd: string[], timeoutMs: number): Promise<ProcResult> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn({ cmd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (err) {
    throw new HttpError(503, `${cmd[0]} is not available: ${(err as Error).message}`);
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill("SIGKILL");
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

let versionCache: { at: number; version: string | null } | null = null;

/** `ffmpeg -version` first line, or null when ffmpeg is missing. Cached for a minute. */
export async function ffmpegVersion(): Promise<string | null> {
  if (versionCache && Date.now() - versionCache.at < 60_000) return versionCache.version;
  let version: string | null = null;
  try {
    if (Bun.which("ffmpeg") && Bun.which("ffprobe")) {
      const r = await runProcess(["ffmpeg", "-hide_banner", "-version"], VERSION_TIMEOUT_MS);
      if (r.code === 0) version = (r.stdout.split("\n")[0] ?? "").trim().slice(0, 120) || "ffmpeg";
    }
  } catch {
    version = null;
  }
  versionCache = { at: Date.now(), version };
  return version;
}

/** Runs ffmpeg with the given arguments (overwrite, quiet); throws a 500 HttpError with the stderr tail on failure. */
export async function runFfmpeg(args: string[], timeoutMs = FFMPEG_TIMEOUT_MS): Promise<void> {
  if (!(await ffmpegVersion())) throw new HttpError(503, "ffmpeg is not installed or not on PATH");
  const r = await runProcess(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], timeoutMs);
  if (r.timedOut) throw new HttpError(504, `ffmpeg took longer than ${Math.round(timeoutMs / 1000)}s and was stopped`);
  if (r.code !== 0) throw new HttpError(500, `ffmpeg failed: ${r.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400) || `exit ${r.code}`}`);
}

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

/** Duration, first video stream size and whether an audio stream exists. */
export async function probeMedia(path: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<MediaInfo> {
  const r = await runProcess(
    ["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", path],
    timeoutMs,
  );
  if (r.code !== 0) throw new HttpError(500, `ffprobe failed: ${r.stderr.trim().slice(0, 300) || `exit ${r.code}`}`);
  let data: { format?: { duration?: string }; streams?: { codec_type?: string; width?: number; height?: number }[] };
  try {
    data = JSON.parse(r.stdout);
  } catch {
    throw new HttpError(500, "ffprobe returned unreadable output");
  }
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const video = streams.find((s) => s.codec_type === "video");
  return {
    duration: Number(data.format?.duration) || 0,
    width: Number(video?.width) || 0,
    height: Number(video?.height) || 0,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
}
