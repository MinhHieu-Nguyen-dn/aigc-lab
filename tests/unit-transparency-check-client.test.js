/** Unit tests for the pixel math and wording of the transparency check tool. */
import { describe, expect, test } from 'bun:test';
import sharp from 'sharp';
import { readImageFileInfo } from '../public/modules/image-file-info.js';
import {
  alphaPlane, countAlpha, dilateMask, findHaze, renderAlphaMask, renderHazeMarks, subjectNeighbourhood,
} from '../public/modules/transparency-analysis.js';
import { detectPaintedCheckerboard, detectSolidBackground } from '../public/modules/painted-background-detection.js';
import { transparencyVerdict } from '../public/modules/transparency-verdict.js';
import { formatShare, toHex } from '../public/modules/image-check-format.js';

/** RGBA image from a function (x, y) => [r, g, b, a]. */
function paint(width, height, colourAt) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set(colourAt(x, y), (y * width + x) * 4);
  return rgba;
}
const raw = (rgba, width, height) => sharp(Buffer.from(rgba.buffer), { raw: { width, height, channels: 4 } });
const inSubject = (x, y, size) => Math.hypot(x - size / 2, y - size / 2) < size * 0.3;
const checker = (cell, light = 255, dark = 204) => (x, y) => {
  const v = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? dark : light;
  return [v, v, v, 255];
};

function verdictOf(rgba, width, height, hasAlphaChannel = true) {
  return transparencyVerdict({
    counts: countAlpha(alphaPlane(rgba)), hasAlphaChannel,
    checkerboard: detectPaintedCheckerboard(rgba, width, height), solid: detectSolidBackground(rgba, width, height),
  });
}

describe('image file info', () => {
  const rgba = paint(16, 16, (x) => [200, 30, 30, x < 8 ? 0 : 255]);
  test.each([
    ['PNG', true, () => raw(rgba, 16, 16).png()],
    ['PNG', false, () => raw(rgba, 16, 16).removeAlpha().png()],
    ['PNG', true, () => raw(rgba, 16, 16).png({ palette: true })],
    ['WebP', true, () => raw(rgba, 16, 16).webp()],
    ['WebP', true, () => raw(rgba, 16, 16).webp({ lossless: true })],
    ['WebP', false, () => raw(rgba, 16, 16).removeAlpha().webp()],
    ['JPEG', false, () => raw(rgba, 16, 16).removeAlpha().jpeg()],
    ['GIF', true, () => raw(rgba, 16, 16).gif()],
    ['AVIF', true, () => raw(rgba, 16, 16).avif()],
    ['AVIF', false, () => raw(rgba, 16, 16).removeAlpha().avif()],
  ])('%s, alpha channel %p', async (format, hasAlphaChannel, encode) => {
    expect(readImageFileInfo(new Uint8Array(await encode().toBuffer()))).toEqual({ format, hasAlphaChannel });
  });

  test('unknown or truncated bytes do not throw', () => {
    expect(readImageFileInfo(new Uint8Array(0)).hasAlphaChannel).toBeNull();
    expect(readImageFileInfo(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')).hasAlphaChannel).toBeNull();
    expect(readImageFileInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47])).hasAlphaChannel).toBeNull();
  });
});

describe('alpha analysis', () => {
  test('counts fully transparent, semi-transparent and opaque pixels', () => {
    expect(countAlpha(Uint8Array.from([0, 0, 1, 254, 255]))).toEqual({ total: 5, transparent: 2, semi: 2, opaque: 1, faint: 1, partial: 0 });
    expect(countAlpha(Uint8Array.from([32, 33, 223, 224]))).toMatchObject({ semi: 4, faint: 1, partial: 2 });
  });

  test('dilation grows a square and stops at the image edge', () => {
    const mask = new Uint8Array(49);
    mask[24] = 1;
    const grown = dilateMask(mask, 7, 7, 1);
    expect([...grown].reduce((a, b) => a + b)).toBe(9);
    expect([grown[16], grown[32], grown[15], grown[8]]).toEqual([1, 1, 0, 0]);
    const corner = new Uint8Array(49);
    corner[0] = 1;
    expect([...dilateMask(corner, 7, 7, 2)].reduce((a, b) => a + b)).toBe(9);
  });

  test('haze is low alpha away from the subject, not its smoothed edge', () => {
    const [w, h] = [20, 1];
    const alpha = new Uint8Array(w);
    alpha[2] = 255; alpha[3] = 20; // edge smoothing
    alpha[12] = 5; alpha[15] = 60; // stray pixels
    const near = subjectNeighbourhood(alpha, w, h);
    expect(findHaze(alpha, near, 32).count).toBe(1);
    expect(findHaze(alpha, near, 60).count).toBe(2);
    expect(findHaze(alpha, near, 32).mask[12]).toBe(1);
  });

  test('mask and marks views', () => {
    expect([...renderAlphaMask(Uint8Array.from([0, 128]))]).toEqual([0, 0, 0, 255, 128, 128, 128, 255]);
    expect([...renderHazeMarks(Uint8Array.from([0, 1]), 2, 1)]).toEqual([0, 0, 0, 0, 255, 0, 200, 255]);
  });
});

describe('painted backgrounds', () => {
  const size = 240;
  const withSubject = (background) => paint(size, size, (x, y) => (inSubject(x, y, size) ? [180, 60, 40, 255] : background(x, y)));

  test.each([[8, 255, 204], [16, 255, 240], [21, 60, 90]])('checkerboard of %d px squares, greys %d and %d', (cell, light, dark) => {
    expect(detectPaintedCheckerboard(withSubject(checker(cell, light, dark)), size, size)?.cell).toBe(cell);
  });

  test('survives JPEG compression', async () => {
    const jpeg = await raw(withSubject(checker(12)), size, size).removeAlpha().jpeg({ quality: 70 }).toBuffer();
    const decoded = await sharp(jpeg).ensureAlpha().raw().toBuffer();
    const { cell } = detectPaintedCheckerboard(new Uint8ClampedArray(decoded), size, size) ?? {};
    expect(Math.abs(cell - 12)).toBeLessThanOrEqual(1);
  });

  test('stripes, noise, gradients, plain white and real transparency are not checkerboards', () => {
    let seed = 7;
    const noise = () => { seed = (seed * 16807) % 2147483647; return seed % 256; };
    const cases = [
      paint(size, size, (x) => (Math.floor(x / 10) % 2 ? [255, 255, 255, 255] : [200, 200, 200, 255])),
      paint(size, size, () => { const v = noise(); return [v, v, v, 255]; }),
      paint(size, size, (x, y) => { const v = Math.round(((x + y) / (2 * size)) * 255); return [v, v, v, 255]; }),
      withSubject(() => [255, 255, 255, 255]),
      withSubject(() => [0, 0, 0, 0]),
    ];
    expect(cases.map((c) => detectPaintedCheckerboard(c, size, size))).toEqual([null, null, null, null, null]);
  });

  test('solid background', () => {
    expect(detectSolidBackground(withSubject(() => [252, 253, 255, 255]), size, size)).toEqual({ rgb: [252, 253, 255], white: true });
    expect(detectSolidBackground(withSubject(() => [0, 200, 80, 255]), size, size)?.white).toBe(false);
    expect(detectSolidBackground(withSubject((x, y) => [x, y, 90, 255]), size, size)).toBeNull();
    expect(detectSolidBackground(withSubject(() => [0, 0, 0, 0]), size, size)).toBeNull();
  });

  test('verdicts', () => {
    const kind = (background) => verdictOf(withSubject(background), size, size).kind;
    expect(kind(() => [0, 0, 0, 0])).toBe('transparent');
    expect(kind(checker(12))).toBe('fake-checkerboard');
    expect(kind(() => [255, 255, 255, 255])).toBe('white-background');
    expect(kind(() => [0, 200, 80, 255])).toBe('solid-background');
    expect(kind((x, y) => [x, y, 90, 255])).toBe('opaque');
    expect(kind((x, y) => [x, y, 90, 250])).toBe('mostly-opaque');
    expect(verdictOf(paint(30, 30, () => [0, 0, 0, 0]), 30, 30).kind).toBe('empty');
  });

  test('a solid border around a few cut-out holes is flagged, not passed', () => {
    const image = paint(size, size, (x, y) => (inSubject(x, y, size) ? [0, 0, 0, 0] : [255, 255, 255, 255]));
    const verdict = verdictOf(image, size, size);
    expect([verdict.kind, verdict.tone, verdict.notes.length]).toEqual(['transparent', 'warn', 1]);
  });

  test('a nearly invisible background is called unclean, not opaque', () => {
    for (const a of [1, 3, 32]) expect(verdictOf(withSubject(() => [0, 0, 0, a]), size, size).kind).toBe('faint-background');
    const fewCleared = withSubject((x) => [0, 0, 0, x < 10 ? 0 : 2]);
    expect(verdictOf(fewCleared, size, size).kind).toBe('faint-background');
    expect(verdictOf(paint(30, 30, () => [0, 0, 0, 128]), 30, 30).kind).toBe('semi-transparent');
  });

  test('notes an alpha channel that has no effect', () => {
    const white = withSubject(() => [255, 255, 255, 255]);
    expect(verdictOf(white, size, size, true).notes).toHaveLength(1);
    expect(verdictOf(white, size, size, false).notes).toHaveLength(0);
  });
});

test('shares never round to a misleading 0% or 100%', () => {
  expect([formatShare(0, 10), formatShare(10, 10), formatShare(1, 1e6), formatShare(999_999, 1e6), formatShare(1, 3)])
    .toEqual(['0%', '100%', '< 0.01%', '> 99.99%', '33.33%']);
  expect(toHex([0, 15, 255])).toBe('#000fff');
});
