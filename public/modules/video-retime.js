/**
 * Lossless speed change of MP4 / MOV files, for the edit slow-down feature: only the time tables
 * are rewritten, the encoded frames are copied as they are (no re-encode, no server processing).
 * Slowing a source whose frame rate would end up too low re-encodes instead (video-slow-encode.js).
 * Works in the browser and in tests: Uint8Array in, Uint8Array out.
 *
 * Supported: ordinary (non-fragmented) files with one main video track. Anything else throws an
 * Error whose message can be shown to the user.
 */
import { findTrack, keepTiming, openVideo, retimeTrack, trackTiming, writeTracks } from './video-retime-tracks.js';

/** How far the real slowed / source length ratio may be from the nominal factor and still be trusted. */
const RATIO_TOLERANCE = 0.05;

/** 1.25 -> {num: 125, den: 100}; the scaler reduces it. */
function rational(factor) {
  const num = Math.round(Number(factor) * 100);
  if (!(num > 0) || Math.abs(num / 100 - factor) > 1e-9) throw new Error(`Unsupported speed factor: ${factor}`);
  return { num, den: 100 };
}

/** Length of the video track in seconds. */
export function videoSeconds(bytes) {
  const { lead, content } = trackTiming(openVideo(bytes, 'Video'));
  return lead + content;
}

/**
 * The same frames shown `factor` times as long (1.5 = plays 1.5x slower), without audio.
 * @param {Uint8Array} bytes
 * @param {number} factor
 */
export function slowDownMp4(bytes, factor) {
  const video = openVideo(bytes, 'Source video');
  // A gap before the first frame is not slowed; restoreSpeedMp4 takes it from the source again.
  retimeTrack(video, rational(factor));
  return writeTracks(video.file, [video]);
}

/**
 * Brings an edit of a slowed video back to the source's length and adds the source's audio track.
 * When the edit is not about `factor` times as long as the source (the model cut or extended it),
 * the nominal factor is used, so that motion still has its original speed.
 * @param {Uint8Array} editedBytes  model output (any codec / timescale)
 * @param {Uint8Array} sourceBytes  the original, unslowed video
 * @param {number} factor           the slow-down that was applied before the edit
 */
export function restoreSpeedMp4(editedBytes, sourceBytes, factor) {
  const nominal = rational(factor);
  const edited = openVideo(editedBytes, 'Edited video');
  const source = openVideo(sourceBytes, 'Source video');
  const target = trackTiming(source);
  const { content } = trackTiming(edited);
  const measured = content / target.content;
  const matches = Math.abs(measured / factor - 1) <= RATIO_TOLERANCE;
  // Whole microseconds keep the ratio an exact integer fraction.
  const ratio = matches
    ? { num: Math.round(target.content * 1e6), den: Math.round(content * 1e6) }
    : { num: nominal.den, den: nominal.num };
  retimeTrack(edited, ratio, target.lead);
  const tracks = [edited];
  const audio = findTrack(source.file, 'soun');
  if (audio) {
    keepTiming(audio);
    tracks.push(audio);
  }
  return writeTracks(edited.file, tracks);
}
