/** Unit tests for the pixel diff math, the shared zoom state and the hand-over of images to the tools. */
import { describe, expect, test } from 'bun:test';
import { changedArea, comparePixels, renderHeatmap } from '../public/modules/pixel-diff-analysis.js';
import { clampView, fitScale, frameArea, MAX_PIXEL_SCALE, placeImage, zoomAt } from '../public/modules/zoom-view-state.js';
import { createLatestRunner } from '../public/modules/image-check-worker-client.js';
import { readSource, referenceSources } from '../public/modules/image-check-sources.js';
import { parsePath, pathFor } from '../public/modules/url-routes.js';

const image = (...pixels) => Uint8ClampedArray.from(pixels.flat());

describe('comparePixels', () => {
  test('identical images', () => {
    const a = image([1, 2, 3, 255], [9, 9, 9, 255]);
    expect(comparePixels(a, a)).toMatchObject({ max: 0, mean: 0, psnr: Infinity, channels: 3 });
  });

  test('max, mean and PSNR of a known difference', () => {
    const result = comparePixels(image([10, 10, 10, 255], [0, 0, 0, 255]), image([13, 10, 4, 255], [0, 0, 0, 255]));
    expect([...result.map]).toEqual([6, 0]);
    expect(result).toMatchObject({ max: 6, mean: 3, channels: 3 });
    expect(result.psnr).toBeCloseTo(10 * Math.log10(65025 / ((9 + 36) / 6)), 6);
    expect(result.histogram[6]).toBe(1);
  });

  test('alpha counts, colour hidden under full transparency does not', () => {
    const result = comparePixels(image([255, 0, 0, 0], [0, 0, 0, 255]), image([0, 255, 0, 0], [0, 0, 0, 155]));
    expect([...result.map]).toEqual([0, 100]);
    expect(result.channels).toBe(4);
  });

  test('refuses images of different sizes', () => {
    expect(() => comparePixels(image([0, 0, 0, 0]), image())).toThrow('same size');
  });
});

test('changed area counts only pixels above the threshold', () => {
  const map = Uint8Array.from([0, 0, 0, 0, 0, 11, 0, 0, 0, 0, 10, 90]); // 4 x 3
  expect(changedArea(map, 4, 3, 10)).toEqual({ changed: 2, box: { x: 1, y: 1, width: 3, height: 2 } });
  expect(changedArea(map, 4, 3, 90)).toEqual({ changed: 0, box: null });
});

test('heatmap is transparent up to the threshold and coloured above it', () => {
  const out = renderHeatmap(Uint8Array.from([10, 11, 255]), 10);
  expect(out[3]).toBe(0);
  expect(out[7]).toBe(255);
  expect([...out.subarray(8)]).toEqual([170, 0, 160, 255]);
  expect(() => renderHeatmap(Uint8Array.from([255]), 255)).not.toThrow();
});

describe('zoom state', () => {
  const box = { width: 400, height: 200 };
  const size = { width: 800, height: 800 };

  test('zoom 1 fits and centres the image', () => {
    expect(placeImage({ zoom: 1, cx: 0.5, cy: 0.5 }, box, size)).toEqual({ scale: 0.25, width: 200, height: 200, left: 100, top: 0 });
  });

  test('zooming keeps the point under the pointer in place', () => {
    const view = { zoom: 4, cx: 0.5, cy: 0.5 };
    const at = (v) => { const p = placeImage(v, box, size); return [(250 - p.left) / p.width, (90 - p.top) / p.height]; };
    const [x, y] = at(view);
    const [x2, y2] = at(zoomAt(view, 1.5, 250, 90, box, size));
    expect(x2).toBeCloseTo(x, 9);
    expect(y2).toBeCloseTo(y, 9);
  });

  test('zoom and position stay in range', () => {
    expect(clampView({ zoom: 0.1, cx: 3, cy: -3 }, box, size)).toEqual({ zoom: 1, cx: 0.5, cy: 0.5 });
    const deep = clampView({ zoom: 1e6, cx: 2, cy: 2 }, box, size);
    expect(deep.zoom * fitScale(box, size)).toBeCloseTo(MAX_PIXEL_SCALE, 6);
    expect(deep.cx).toBeLessThan(1);
  });

  test('framing an area makes all of it visible', () => {
    const area = { x: 600, y: 100, width: 50, height: 40 };
    const p = placeImage(frameArea(area, box, size), box, size);
    expect(p.left + area.x * p.scale).toBeGreaterThanOrEqual(0);
    expect(p.top + (area.y + area.height) * p.scale).toBeLessThanOrEqual(box.height);
  });
});

test('latest runner skips values that were replaced while it was busy', async () => {
  const seen = [];
  let release;
  const run = createLatestRunner(async (value) => {
    seen.push(value);
    if (value === 1) await new Promise((resolve) => { release = resolve; });
  });
  const first = run(1);
  void run(2);
  void run(3);
  release();
  await first;
  expect(seen).toEqual([1, 3]);
});

describe('image sources', () => {
  test('only image references that still have a file are offered, numbered as sent', () => {
    expect(referenceSources([
      { filename: 'a.png', url: '/files/a', media: 'image' }, { filename: 'b.mp4', url: '/files/b', media: 'video' },
      { filename: 'gone.png' }, { filename: 'c.png', url: '/files/c' },
    ])).toEqual([{ name: '#1 a.png', url: '/files/a' }, { name: '#4 c.png', url: '/files/c' }]);
    expect(referenceSources(undefined)).toEqual([]);
  });

  test('failed and expired downloads are errors', async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response('', { status: 404 });
      await expect(readSource({ name: 'x', url: '/files/x' })).rejects.toThrow('HTTP 404');
      globalThis.fetch = async () => new Response('<svg/>', { headers: { 'x-asset-expired': '1' } });
      await expect(readSource({ name: 'x', url: '/files/x' })).rejects.toThrow('hết hạn');
    } finally { globalThis.fetch = original; }
  });
});

test.each([['transparency-check', '/tools/transparency'], ['pixel-diff', '/tools/pixel-diff']])('%s has its own URL', (view, path) => {
  expect(pathFor({ view })).toBe(path);
  expect(parsePath(path)).toEqual({ view });
});
