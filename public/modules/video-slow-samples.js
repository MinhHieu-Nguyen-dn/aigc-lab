/**
 * Pure MP4 / MOV helpers for the re-encoding slow-down (video-slow-encode.js): read the encoded
 * frames of the source for a decoder, and write newly encoded H.264 frames as a video-only file.
 */
import { child, fourcc, need, readEdits, readTimescale, setTimescaleAndDuration, viewOf, writeEdits } from './video-retime-boxes.js';
import { openVideo, readChunks, sampleSizer, trackTiming, writeTracks } from './video-retime-tracks.js';

/** Models reject videos outside this average frame rate. */
export const MIN_FPS = 24;
export const MAX_FPS = 60;
const TIMESCALE = 90000;
/** Bytes of a `stsd` payload before the first box inside its video sample entry. */
const ENTRY_EXTRAS = 8 + 8 + 78;

const stblOf = (trak) => need(trak, 'mdia', 'minf', 'stbl');

/** Values of a run-length table (`stts` / `ctts`), one per sample. */
function perSample(node) {
  if (!node) return [];
  const view = viewOf(node.data);
  const out = [];
  for (let i = 0; i < view.getUint32(4); i++) {
    const value = view.getInt32(12 + i * 8);
    for (let n = view.getUint32(8 + i * 8); n > 0; n--) out.push(value);
  }
  return out;
}

const hex = (value) => value.toString(16).padStart(2, '0');

/** WebCodecs codec string and decoder description of the track's first sample entry. */
function codecConfig(trak) {
  const stsd = need(stblOf(trak), 'stsd').data;
  const format = fourcc(stsd, 12);
  const view = viewOf(stsd);
  let description = null;
  for (let at = ENTRY_EXTRAS; at + 8 <= stsd.length && view.getUint32(at) >= 8; at += view.getUint32(at)) {
    const type = fourcc(stsd, at + 4);
    if (type === 'avcC' || type === 'hvcC') description = stsd.slice(at + 8, at + view.getUint32(at));
  }
  if (!description) throw new Error('Slow-down of this video needs H.264 or HEVC; convert it first.');
  let codec;
  if (format === 'avc1' || format === 'avc3') codec = `${format}.${hex(description[1])}${hex(description[2])}${hex(description[3])}`;
  else if (format === 'hvc1' || format === 'hev1') {
    const d = viewOf(description);
    let compatibility = 0;
    for (let bit = 0, flags = d.getUint32(2); bit < 32; bit++, flags >>>= 1) compatibility = compatibility * 2 + (flags & 1);
    const constraints = [...description.subarray(6, 12)];
    while (constraints.length && !constraints.at(-1)) constraints.pop();
    codec = [format, `${['', 'A', 'B', 'C'][description[1] >> 6]}${description[1] & 31}`, compatibility.toString(16),
      `${description[1] & 32 ? 'H' : 'L'}${description[12]}`, ...constraints.map((c) => c.toString(16))].join('.');
  } else throw new Error('Slow-down of this video needs H.264 or HEVC; convert it first.');
  return { codec, description, codedWidth: view.getUint16(40), codedHeight: view.getUint16(42) };
}

/**
 * The source's frames in decode order, `time` being where each is shown on the source timeline
 * (negative or past `content` when the edit list trims it).
 */
export function readVideoSamples(bytes) {
  const video = openVideo(bytes, 'Source video');
  const { trak } = video;
  const stbl = stblOf(trak);
  const timescale = readTimescale(need(trak, 'mdia', 'mdhd'));
  const { content } = trackTiming(video);
  const sizeOf = sampleSizer(stbl, false);
  const durations = perSample(need(stbl, 'stts'));
  const offsets = perSample(child(stbl, 'ctts'));
  const stss = child(stbl, 'stss');
  const keys = stss && new Set(Array.from({ length: viewOf(stss.data).getUint32(4) }, (_, i) => viewOf(stss.data).getUint32(8 + i * 4) - 1));
  const chunks = readChunks(video, false);
  const stsc = viewOf(need(stbl, 'stsc').data);
  const mediaStart = (readEdits(trak) ?? []).find((e) => e.mediaTime >= 0)?.mediaTime;
  const samples = [];
  let group = 0;
  let decodeTicks = 0;
  chunks.forEach((chunk, index) => {
    while (group + 1 < stsc.getUint32(4) && stsc.getUint32(8 + (group + 1) * 12) <= index + 1) group++;
    let at = chunk.offset;
    for (let n = stsc.getUint32(12 + group * 12); n > 0 && samples.length < durations.length; n--) {
      const i = samples.length;
      const size = sizeOf(i, 1);
      samples.push({ data: bytes.subarray(at, at + size), ticks: decodeTicks + (offsets[i] ?? 0), key: keys ? keys.has(i) : true });
      decodeTicks += durations[i];
      at += size;
    }
  });
  const start = mediaStart ?? samples.reduce((low, s) => Math.min(low, s.ticks), Infinity);
  return { samples: samples.map(({ data, ticks, key }) => ({ data, key, time: (ticks - start) / timescale })), content, config: codecConfig(trak) };
}

/** Average frame rate of the source video. */
export function sourceFps(bytes) {
  const { samples, content } = readVideoSamples(bytes);
  return samples.filter((s) => s.time > -1e-6 && s.time < content - 1e-6).length / content;
}

/** True when showing the same frames `factor` times as long leaves the accepted frame rate. */
export function needsMoreFrames(bytes, factor) {
  const slowed = sourceFps(bytes) / factor;
  return slowed < MIN_FPS - 1e-6 || slowed > MAX_FPS + 1e-6;
}

const u32 = (...values) => {
  const data = new Uint8Array(values.length * 4);
  values.forEach((v, i) => viewOf(data).setUint32(i * 4, v));
  return data;
};

/** `stsd` with one `avc1` entry. */
function avcSampleDescription(width, height, avcC) {
  const entrySize = 86 + 8 + avcC.length;
  const data = new Uint8Array(8 + entrySize);
  const view = viewOf(data);
  const text = (at, value) => { for (let i = 0; i < 4; i++) data[at + i] = value.charCodeAt(i); };
  view.setUint32(4, 1);
  view.setUint32(8, entrySize);
  text(12, 'avc1');
  view.setUint16(22, 1); // data reference index
  view.setUint16(40, width);
  view.setUint16(42, height);
  view.setUint32(44, 0x480000); // 72 dpi
  view.setUint32(48, 0x480000);
  view.setUint16(56, 1); // frames per sample
  view.setUint16(90, 24); // depth
  view.setInt16(92, -1);
  view.setUint32(94, 8 + avcC.length);
  text(98, 'avcC');
  data.set(avcC, 102);
  return data;
}

/**
 * A video-only MP4 of constant `fps` made from encoded H.264 frames (no reordering). Picture size,
 * rotation and file metadata are taken from the source.
 * @param {Uint8Array} sourceBytes
 * @param {{chunks: {data: Uint8Array, key: boolean}[], description: Uint8Array, fps: number}} encoded
 */
export function writeEncodedVideo(sourceBytes, { chunks, description, fps }) {
  const { file, trak } = openVideo(sourceBytes, 'Source video');
  const { codedWidth, codedHeight } = codecConfig(trak);
  const delta = Math.round(TIMESCALE / fps);
  const media = new Uint8Array(chunks.reduce((sum, c) => sum + c.data.length, 0));
  chunks.reduce((at, c) => { media.set(c.data, at); return at + c.data.length; }, 0);
  const keys = chunks.flatMap((c, i) => (c.key ? [i + 1] : []));
  const stbl = stblOf(trak);
  stbl.children = [
    { type: 'stsd', data: avcSampleDescription(codedWidth, codedHeight, description) },
    { type: 'stts', data: u32(0, 1, chunks.length, delta) },
    { type: 'stss', data: u32(0, keys.length, ...keys) },
    { type: 'stsc', data: u32(0, 1, 1, chunks.length, 1) },
    { type: 'stsz', data: u32(0, 0, chunks.length, ...chunks.map((c) => c.data.length)) },
    { type: 'stco', data: u32(0, 1, 0) },
  ];
  setTimescaleAndDuration(need(trak, 'mdia', 'mdhd'), TIMESCALE, chunks.length * delta);
  writeEdits(trak, []);
  const track = { file: { ...file, bytes: media }, trak, seconds: (chunks.length * delta) / TIMESCALE };
  return writeTracks({ ...file, bytes: media }, [track]);
}
