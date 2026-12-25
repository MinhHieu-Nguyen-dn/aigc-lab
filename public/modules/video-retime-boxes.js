/**
 * Minimal ISO-BMFF (MP4 / MOV) box reader and writer for video-retime.js: splits a non-fragmented
 * file into its `ftyp` and an editable `moov` tree, and rebuilds the header boxes that hold times.
 * Pure functions on Uint8Array; nothing here decodes or re-encodes media.
 */

/** Boxes opened into children; every other box stays an opaque payload. */
const CONTAINERS = new Set(['moov', 'trak', 'edts', 'mdia', 'minf', 'stbl']);
/** Boxes a real MP4 / MOV file starts with. */
const FIRST_BOXES = new Set(['ftyp', 'styp', 'moov', 'moof', 'mdat', 'free', 'skip', 'wide', 'pnot', 'uuid']);
const U32 = 0x100000000;

export const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
export const fourcc = (bytes, at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);

export function readU64(view, at) {
  return view.getUint32(at) * U32 + view.getUint32(at + 4);
}
function writeU64(view, at, value) {
  view.setUint32(at, Math.floor(value / U32));
  view.setUint32(at + 4, value % U32);
}

/** Boxes found in bytes[start, end): `[{type, start, bodyStart, end}]`. Throws when a size is impossible. */
function scanBoxes(bytes, start, end) {
  const view = viewOf(bytes);
  const boxes = [];
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    const type = fourcc(bytes, at + 4);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) throw new Error('This video file is damaged (truncated box).');
      size = readU64(view, at + 8);
      header = 16;
    } else if (size === 0) size = end - at; // runs to the end of the file
    if (size < header || at + size > end) throw new Error(`This video file is damaged or incomplete (box "${type}").`);
    boxes.push({ type, start: at, bodyStart: at + header, end: at + size });
    at += size;
  }
  return boxes;
}

/** Tree node: `{type, children}` for containers, `{type, data}` (a private copy) for the rest. */
function readNode(bytes, box) {
  if (!CONTAINERS.has(box.type)) return { type: box.type, data: bytes.slice(box.bodyStart, box.end) };
  return { type: box.type, children: scanBoxes(bytes, box.bodyStart, box.end).map((b) => readNode(bytes, b)) };
}

/** @returns {{bytes: Uint8Array, ftyp: object|null, moov: object}} */
export function parseMp4(bytes) {
  if (bytes.length < 8 || !FIRST_BOXES.has(fourcc(bytes, 4))) throw new Error('This file is not an MP4 or MOV video.');
  const top = scanBoxes(bytes, 0, bytes.length);
  const moovBox = top.find((b) => b.type === 'moov');
  if (top.some((b) => b.type === 'moof')) throw new Error('Fragmented MP4 files are not supported.');
  if (!moovBox) throw new Error('This file is not a complete MP4 or MOV video (no "moov" box).');
  const moov = readNode(bytes, moovBox);
  if (child(moov, 'mvex')) throw new Error('Fragmented MP4 files are not supported.');
  need(moov, 'mvhd');
  const ftypBox = top.find((b) => b.type === 'ftyp');
  return { bytes, ftyp: ftypBox ? readNode(bytes, ftypBox) : null, moov };
}

export const child = (node, type) => node.children?.find((c) => c.type === type) ?? null;

/** Descendant at `path`; throws a readable error when any step is missing. */
export function need(node, ...path) {
  let at = node;
  for (const type of path) {
    at = child(at, type);
    if (!at) throw new Error(`This video file cannot be processed (missing "${type}" box).`);
  }
  return at;
}

export function nodeSize(node) {
  return 8 + (node.children ? node.children.reduce((sum, c) => sum + nodeSize(c), 0) : node.data.length);
}

/** Writes the node at `at` and returns the position after it. */
export function writeNode(out, at, node) {
  const view = viewOf(out);
  view.setUint32(at, nodeSize(node));
  for (let i = 0; i < 4; i++) out[at + 4 + i] = node.type.charCodeAt(i);
  if (!node.children) {
    out.set(node.data, at + 8);
    return at + 8 + node.data.length;
  }
  return node.children.reduce((pos, c) => writeNode(out, pos, c), at + 8);
}

/** Offsets of the fields after the version-dependent creation / modification times. */
const timesEnd = (data) => (data[0] === 1 ? 20 : 12);

/** `mvhd` and `mdhd` share this layout: ..., timescale, duration. */
export function readTimescale(node) {
  return viewOf(node.data).getUint32(timesEnd(node.data));
}

/** Rebuilds an `mvhd` / `mdhd` payload as version 1 (64-bit times) with a new timescale and duration. */
export function setTimescaleAndDuration(node, timescale, duration) {
  const old = node.data;
  const oldView = viewOf(old);
  const v1 = old[0] === 1;
  const tail = old.subarray(v1 ? 32 : 20);
  const data = new Uint8Array(32 + tail.length);
  const view = viewOf(data);
  data.set(old.subarray(0, 4));
  data[0] = 1;
  writeU64(view, 4, v1 ? readU64(oldView, 4) : oldView.getUint32(4));
  writeU64(view, 12, v1 ? readU64(oldView, 12) : oldView.getUint32(8));
  view.setUint32(20, timescale);
  writeU64(view, 24, duration);
  data.set(tail, 32);
  node.data = data;
}

/** Sets the track id and the duration (movie timescale), and marks the track enabled. */
export function setTrackHeader(tkhd, trackId, duration) {
  const { data } = tkhd;
  const view = viewOf(data);
  const at = timesEnd(data);
  data[3] |= 3; // enabled, in movie
  view.setUint32(at, trackId);
  if (data[0] === 1) writeU64(view, at + 8, duration);
  else view.setUint32(at + 8, Math.min(duration, U32 - 1));
}

/** Edit list entries `[{duration, mediaTime, rate}]` (`mediaTime` -1 = empty edit), or null without one. */
export function readEdits(trak) {
  const elst = child(trak, 'edts') && child(child(trak, 'edts'), 'elst');
  if (!elst) return null;
  const view = viewOf(elst.data);
  const v1 = elst.data[0] === 1;
  const size = v1 ? 20 : 12;
  const count = view.getUint32(4);
  if (8 + count * size > elst.data.length) throw new Error('This video file is damaged (edit list).');
  return Array.from({ length: count }, (_, i) => {
    const at = 8 + i * size;
    if (!v1) return { duration: view.getUint32(at), mediaTime: view.getInt32(at + 4), rate: view.getUint32(at + 8) };
    const high = view.getInt32(at + 8);
    return { duration: readU64(view, at), mediaTime: high < 0 ? -1 : readU64(view, at + 8), rate: view.getUint32(at + 16) };
  });
}

/** Replaces the track's edit list (removes it when `edits` is empty). */
export function writeEdits(trak, edits) {
  trak.children = trak.children.filter((c) => c.type !== 'edts');
  if (!edits.length) return;
  const data = new Uint8Array(8 + edits.length * 20);
  const view = viewOf(data);
  data[0] = 1;
  view.setUint32(4, edits.length);
  edits.forEach((edit, i) => {
    const at = 8 + i * 20;
    writeU64(view, at, edit.duration);
    if (edit.mediaTime < 0) {
      view.setInt32(at + 8, -1);
      view.setInt32(at + 12, -1);
    } else writeU64(view, at + 8, edit.mediaTime);
    view.setUint32(at + 16, edit.rate);
  });
  const at = trak.children.findIndex((c) => c.type === 'tkhd') + 1;
  trak.children.splice(at, 0, { type: 'edts', children: [{ type: 'elst', data }] });
}
