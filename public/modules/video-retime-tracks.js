/**
 * Track-level helpers for video-retime.js: durations, scaling of the sample time tables, and
 * writing chosen tracks (possibly from two different files) into one new MP4 / MOV.
 */
import {
  child, fourcc, need, nodeSize, parseMp4, readEdits, readTimescale, readU64, setTimescaleAndDuration, setTrackHeader,
  viewOf, writeEdits, writeNode,
} from './video-retime-boxes.js';

/** Movie timescale of written files (edit list and header durations). */
const MOVIE_TIMESCALE = 90000;
const MAX_I32 = 0x7fffffff;
/** Exact scaling must not blow the timescale up beyond this; a rounded finer one is used instead. */
const MAX_NEAT_TIMESCALE = 1e7;

const stblOf = (trak) => need(trak, 'mdia', 'minf', 'stbl');
const mdhdOf = (trak) => need(trak, 'mdia', 'mdhd');

/** `[[count, value], ...]` of a run-length table (`stts` / `ctts`). */
function readRuns(node, signed = false) {
  const view = viewOf(node.data);
  const count = view.getUint32(4);
  if (8 + count * 8 > node.data.length) throw new Error(`This video file is damaged ("${node.type}" table).`);
  return Array.from({ length: count }, (_, i) => [view.getUint32(8 + i * 8), signed ? view.getInt32(12 + i * 8) : view.getUint32(12 + i * 8)]);
}

/** First track with this handler (`vide` / `soun`) that has samples, as `{file, trak}`, or null. */
export function findTrack(file, handler) {
  for (const trak of file.moov.children.filter((c) => c.type === 'trak')) {
    if (fourcc(need(trak, 'mdia', 'hdlr').data, 8) !== handler) continue;
    if (readRuns(need(stblOf(trak), 'stts')).some(([count]) => count > 0)) return { file, trak };
  }
  return null;
}

/** Parses `bytes` and returns its video track; `what` names the file in error messages. */
export function openVideo(bytes, what) {
  let file;
  try {
    file = parseMp4(bytes);
  } catch (err) {
    throw new Error(`${what}: ${err.message}`);
  }
  const video = findTrack(file, 'vide');
  if (!video) throw new Error(`${what}: this file has no video track.`);
  const stsd = need(stblOf(video.trak), 'stsd').data;
  if (fourcc(stsd, 12) === 'encv') throw new Error(`${what}: protected (encrypted) videos are not supported.`);
  return video;
}

/**
 * Shown length of a track in seconds: `lead` is the empty edit before the first frame, `content`
 * the media that follows (the edit list may trim it).
 */
export function trackTiming({ file, trak }) {
  const timescale = readTimescale(mdhdOf(trak));
  const movieTimescale = readTimescale(need(file.moov, 'mvhd'));
  if (!timescale || !movieTimescale) throw new Error('This video file has no valid timescale.');
  const media = readRuns(need(stblOf(trak), 'stts')).reduce((sum, [count, delta]) => sum + count * delta, 0) / timescale;
  const edits = readEdits(trak) ?? [];
  let lead = 0;
  let edited = 0;
  for (const { duration, mediaTime } of edits) {
    if (mediaTime >= 0) edited += duration / movieTimescale;
    else if (!edited) lead += duration / movieTimescale;
  }
  // The edit list is rounded to the coarse movie timescale: only a real trim replaces the exact sum.
  // A zero edit duration means "the whole media".
  const trimmed = edited > 0 && edited < media - 2 / movieTimescale;
  const content = trimmed ? edited : media;
  if (!(content > 0)) throw new Error('This video has no duration.');
  return { lead, content };
}

function scaleRuns(node, by) {
  const view = viewOf(node.data);
  // Composition offsets may be negative; both tables are bounded to 31 bits by scaleTrack.
  for (let at = 12; at + 4 <= node.data.length; at += 8) view.setInt32(at, view.getInt32(at) * by);
}

function gcd(a, b) {
  return b ? gcd(b, a % b) : a;
}

/**
 * Integers `{ticks, scale}` so that multiplying sample times by `ticks` and the timescale by
 * `scale` changes the duration by `ratio` (a rational `{num, den}`), exactly when it fits.
 */
function scaleTrack({ trak }, { num, den }) {
  const stbl = stblOf(trak);
  const mdhd = mdhdOf(trak);
  const timescale = readTimescale(mdhd);
  const stts = need(stbl, 'stts');
  const ctts = child(stbl, 'ctts');
  const largest = [...readRuns(stts), ...(ctts ? readRuns(ctts, true) : [])].reduce((max, [, v]) => Math.max(max, Math.abs(v)), 1);
  const divisor = Number.isInteger(num) && Number.isInteger(den) ? gcd(num, den) : 1;
  let ticks = num / divisor;
  let newTimescale = (timescale * den) / divisor;
  if (!Number.isInteger(ticks) || ticks * largest > MAX_I32 || newTimescale > Math.max(MAX_NEAT_TIMESCALE, timescale * 4)) {
    // Not representable exactly: use a fine timescale so that rounding stays below 1 ppm.
    const perTick = (timescale * den) / num;
    ticks = Math.max(1, Math.min(Math.ceil(1e6 / perTick), Math.floor(MAX_I32 / largest)));
    newTimescale = Math.round(perTick * ticks);
  }
  if (ticks * largest > MAX_I32 || newTimescale > MAX_I32 || newTimescale < 1) throw new Error('This video\'s time format cannot be changed.');
  scaleRuns(stts, ticks);
  if (ctts) scaleRuns(ctts, ticks);
  // Optional summary of the composition offsets; it would be stale now.
  stbl.children = stbl.children.filter((c) => c.type !== 'cslg');
  const total = readRuns(stts).reduce((sum, [count, delta]) => sum + count * delta, 0);
  setTimescaleAndDuration(mdhd, newTimescale, total);
  return ticks;
}

/**
 * Changes the track's speed: its content lasts `ratio.num / ratio.den` times as long. Edit list
 * times are converted to the written movie timescale; leading gaps are replaced by `lead` seconds.
 */
export function retimeTrack(track, ratio, lead = 0) {
  const movieTimescale = readTimescale(need(track.file.moov, 'mvhd'));
  const edits = readEdits(track.trak) ?? [];
  const { content } = trackTiming(track);
  const ticks = scaleTrack(track, ratio);
  const speed = ratio.num / ratio.den;
  const kept = edits.filter((e) => e.mediaTime >= 0).map((e) => ({
    ...e, mediaTime: e.mediaTime * ticks, duration: Math.ceil(((e.duration / movieTimescale) * speed) * MOVIE_TIMESCALE - 1e-6),
  }));
  // One edit covering everything: write the exact length instead of the rounded one.
  if (kept.length === 1) kept[0].duration = Math.ceil(content * speed * MOVIE_TIMESCALE - 1e-6);
  finishEdits(track, kept, lead, content * speed);
}

/** Keeps the track's own timing; only converts its edit list to the written movie timescale. */
export function keepTiming(track) {
  const movieTimescale = readTimescale(need(track.file.moov, 'mvhd'));
  const { lead, content } = trackTiming(track);
  const edits = (readEdits(track.trak) ?? []).map((e) => ({ ...e, duration: Math.round((e.duration / movieTimescale) * MOVIE_TIMESCALE) }));
  const leading = edits.findIndex((e) => e.mediaTime >= 0);
  finishEdits(track, leading < 0 ? [] : edits.slice(leading), lead, content);
}

function finishEdits(track, edits, lead, content) {
  const all = lead > 0
    ? [{ duration: Math.round(lead * MOVIE_TIMESCALE), mediaTime: -1, rate: 0x10000 },
      ...(edits.length ? edits : [{ duration: Math.ceil(content * MOVIE_TIMESCALE - 1e-6), mediaTime: 0, rate: 0x10000 }])]
    : edits;
  writeEdits(track.trak, all);
  track.seconds = lead + content;
}

/** Bytes used by `count` samples starting at `first`, from `stsz` / `stz2` (or the PCM frame layout). */
export function sampleSizer(stbl, isAudio) {
  const stsd = need(stbl, 'stsd').data;
  const stsz = child(stbl, 'stsz');
  if (stsz) {
    const view = viewOf(stsz.data);
    const fixed = view.getUint32(4);
    if (!fixed) {
      if (12 + view.getUint32(8) * 4 > stsz.data.length) throw new Error('This video file is damaged ("stsz" table).');
      return (first, count) => {
        let sum = 0;
        for (let i = first; i < first + count; i++) sum += view.getUint32(12 + i * 4);
        return sum;
      };
    }
    if (isAudio && stsd.length >= 44) {
      // Old QuickTime PCM: the table says 1 byte per sample; the real size is in the sound description.
      const sound = viewOf(stsd);
      const version = sound.getUint16(24);
      if (version === 1 && stsd.length >= 60 && sound.getUint32(44) && sound.getUint32(52)) {
        return (_first, count) => (count / sound.getUint32(44)) * sound.getUint32(52);
      }
      if (version === 0 && fixed === 1) return (_first, count) => count * sound.getUint16(32) * Math.ceil(sound.getUint16(34) / 8);
    }
    return (_first, count) => count * fixed;
  }
  const stz2 = need(stbl, 'stz2').data;
  const bits = stz2[7];
  return (first, count) => {
    let sum = 0;
    for (let i = first; i < first + count; i++) {
      if (bits === 4) sum += i % 2 ? stz2[12 + (i >> 1)] & 15 : stz2[12 + (i >> 1)] >> 4;
      else sum += bits === 8 ? stz2[12 + i] : viewOf(stz2).getUint16(12 + i * 2);
    }
    return sum;
  };
}

/** Chunks of a track: `[{track, index, offset, size, time}]` (`time` in seconds, for interleaving). */
export function readChunks(track, isAudio) {
  const { file, trak } = track;
  const stbl = stblOf(trak);
  const wide = child(stbl, 'co64');
  const table = wide ?? need(stbl, 'stco');
  const view = viewOf(table.data);
  const count = view.getUint32(4);
  if (8 + count * (wide ? 8 : 4) > table.data.length) throw new Error('This video file is damaged (chunk table).');
  const stscView = viewOf(need(stbl, 'stsc').data);
  const groups = stscView.getUint32(4);
  const sizeOf = sampleSizer(stbl, isAudio);
  const runs = readRuns(need(stbl, 'stts'));
  const timescale = readTimescale(mdhdOf(trak));
  let run = 0;
  let usedInRun = 0;
  let ticks = 0;
  const advance = (samples) => {
    for (let left = samples; left > 0 && run < runs.length;) {
      const take = Math.min(left, runs[run][0] - usedInRun);
      ticks += take * runs[run][1];
      usedInRun += take;
      left -= take;
      if (usedInRun >= runs[run][0]) { run++; usedInRun = 0; }
    }
  };
  const chunks = [];
  let group = 0;
  let sample = 0;
  for (let index = 0; index < count; index++) {
    while (group + 1 < groups && stscView.getUint32(8 + (group + 1) * 12) <= index + 1) group++;
    const samples = stscView.getUint32(12 + group * 12);
    const offset = wide ? readU64(view, 8 + index * 8) : view.getUint32(8 + index * 4);
    const size = sizeOf(sample, samples);
    if (!Number.isInteger(size) || offset + size > file.bytes.length) throw new Error('This video file is damaged or incomplete (media data is missing).');
    chunks.push({ track, index, offset, size, time: ticks / timescale });
    advance(samples);
    sample += samples;
  }
  return chunks;
}

/** Adds a QuickTime compatible brand, so readers parse QuickTime sound descriptions copied into an MP4. */
function withQuickTimeBrand(ftyp) {
  const brands = [];
  for (let at = 0; at + 4 <= ftyp.data.length; at += 4) if (at !== 4) brands.push(fourcc(ftyp.data, at));
  if (brands.includes('qt  ')) return ftyp;
  const data = new Uint8Array(ftyp.data.length + 4);
  data.set(ftyp.data);
  data.set([0x71, 0x74, 0x20, 0x20], ftyp.data.length); // 'qt  '
  return { type: 'ftyp', data };
}

const isQuickTime = ({ ftyp }) => !ftyp || fourcc(ftyp.data, 0) === 'qt  ';

/**
 * Writes `ftyp`, `moov`, `mdat` with only the given (already retimed) tracks. File-level metadata
 * comes from `base`; media data is copied unchanged, interleaved by time.
 */
export function writeTracks(base, tracks) {
  const entries = tracks.map((track) => {
    const isAudio = fourcc(need(track.trak, 'mdia', 'hdlr').data, 8) === 'soun';
    return { track, chunks: readChunks(track, isAudio) };
  });
  const chunks = entries.flatMap((e) => e.chunks).sort((a, b) => a.time - b.time);
  const mediaSize = chunks.reduce((sum, c) => sum + c.size, 0);

  entries.forEach(({ track, chunks: own }, i) => {
    // References to dropped tracks (time code, chapters) would dangle.
    track.trak.children = track.trak.children.filter((c) => c.type !== 'tref');
    setTrackHeader(need(track.trak, 'tkhd'), i + 1, Math.round(track.seconds * MOVIE_TIMESCALE));
    const stbl = stblOf(track.trak);
    const at = stbl.children.findIndex((c) => c.type === 'stco' || c.type === 'co64');
    const data = new Uint8Array(8 + own.length * 4);
    viewOf(data).setUint32(4, own.length);
    stbl.children[at] = { type: 'stco', data };
    track.offsets = viewOf(data);
  });
  const mvhd = need(base.moov, 'mvhd');
  setTimescaleAndDuration(mvhd, MOVIE_TIMESCALE, Math.round(Math.max(...tracks.map((t) => t.seconds)) * MOVIE_TIMESCALE));
  viewOf(mvhd.data).setUint32(mvhd.data.length - 4, tracks.length + 1); // next track id
  const extras = base.moov.children.filter((c) => c.type === 'udta' || c.type === 'meta');
  const moov = { type: 'moov', children: [mvhd, ...tracks.map((t) => t.trak), ...extras] };

  const ftyp = base.ftyp && !isQuickTime(base) && tracks.some((t) => isQuickTime(t.file)) ? withQuickTimeBrand(base.ftyp) : base.ftyp;
  const head = (ftyp ? nodeSize(ftyp) : 0) + nodeSize(moov);
  const total = head + 8 + mediaSize;
  if (total > 0xffffffff) throw new Error('This video is too large to process in the browser.');
  const out = new Uint8Array(total);
  let at = head + 8;
  for (const chunk of chunks) {
    out.set(chunk.track.file.bytes.subarray(chunk.offset, chunk.offset + chunk.size), at);
    chunk.track.offsets.setUint32(8 + chunk.index * 4, at);
    at += chunk.size;
  }
  // The tables are filled in now, so the header can be written.
  const mdatAt = writeNode(out, ftyp ? writeNode(out, 0, ftyp) : 0, moov);
  viewOf(out).setUint32(mdatAt, 8 + mediaSize);
  out.set([0x6d, 0x64, 0x61, 0x74], mdatAt + 4); // 'mdat'
  return out;
}
