/**
 * Web Worker behind the transparency check and pixel diff tools: decodes images and runs the
 * pixel math off the page's thread, so 4096 px images do not freeze it. It makes no requests.
 * Messages are handled strictly in order, so a slow first load cannot overwrite a later one.
 */
import { readImageFileInfo } from './image-file-info.js';
import {
  alphaPlane, countAlpha, findHaze, renderAlphaMask, renderHazeMarks, subjectNeighbourhood,
} from './transparency-analysis.js';
import { detectPaintedCheckerboard, detectSolidBackground } from './painted-background-detection.js';
import { transparencyVerdict } from './transparency-verdict.js';
import { changedArea, comparePixels, renderHeatmap } from './pixel-diff-analysis.js';

const MAX_PIXELS = 50_000_000;

/** Decoded inputs by name ('image', 'before', 'after'): { bitmap, info }. */
const slots = new Map();
let alphaState = null; // { slot, alpha, near, width, height }
let diffState = null; // { a, b, map, width, height }

/** RGBA of a bitmap at the given size. A 2D canvas keeps alpha exact; only colours at low alpha are rounded. */
function readPixels(bitmap, width = bitmap.width, height = bitmap.height) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Trình duyệt không cấp được canvas cho ảnh này.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

const toBitmap = (rgba, width, height) => createImageBitmap(new ImageData(rgba, width, height));

async function load({ slot, blob }) {
  slots.get(slot)?.bitmap.close();
  slots.delete(slot);
  if (alphaState?.slot === slot) alphaState = null;
  if (slot !== 'image') diffState = null;
  const info = readImageFileInfo(new Uint8Array(await blob.arrayBuffer()));
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error('Không đọc được file này như một ảnh (file hỏng hoặc trình duyệt không hỗ trợ định dạng).');
  }
  if (bitmap.width * bitmap.height > MAX_PIXELS) {
    const size = `${bitmap.width}×${bitmap.height}`;
    bitmap.close();
    throw new Error(`Ảnh ${size} quá lớn; tối đa ${MAX_PIXELS / 1e6} megapixel.`);
  }
  slots.set(slot, { bitmap, info });
  return { width: bitmap.width, height: bitmap.height, ...info };
}

async function transparency({ slot }) {
  const { bitmap, info } = slots.get(slot);
  const { width, height } = bitmap;
  const rgba = readPixels(bitmap);
  const alpha = alphaPlane(rgba);
  const counts = countAlpha(alpha);
  alphaState = { slot, alpha, near: subjectNeighbourhood(alpha, width, height), width, height };
  const verdict = transparencyVerdict({
    counts, hasAlphaChannel: info.hasAlphaChannel,
    checkerboard: detectPaintedCheckerboard(rgba, width, height), solid: detectSolidBackground(rgba, width, height),
  });
  return { counts, verdict, mask: await toBitmap(renderAlphaMask(alpha), width, height) };
}

async function haze({ ceiling }) {
  const { alpha, near, width, height } = alphaState;
  const { mask, count } = findHaze(alpha, near, ceiling);
  return { count, marks: await toBitmap(renderHazeMarks(mask, width, height), width, height) };
}

/** Compare at the size of `sizeOf` ('before' or 'after'); the other image is resampled if it differs. */
function compare({ sizeOf }) {
  diffState = null;
  const { width, height } = slots.get(sizeOf).bitmap;
  const a = readPixels(slots.get('before').bitmap, width, height);
  const b = readPixels(slots.get('after').bitmap, width, height);
  const { map, ...stats } = comparePixels(a, b);
  diffState = { a, b, map, width, height };
  return { ...stats, width, height };
}

async function diffView({ threshold }) {
  const { map, width, height } = diffState;
  return { ...changedArea(map, width, height, threshold), heatmap: await toBitmap(renderHeatmap(map, threshold), width, height) };
}

function pixel({ x, y }) {
  const { a, b, map, width } = diffState;
  const i = y * width + x;
  return { before: [...a.subarray(i * 4, i * 4 + 4)], after: [...b.subarray(i * 4, i * 4 + 4)], difference: map[i] };
}

const OPERATIONS = { load, transparency, haze, compare, diffView, pixel };
let queue = Promise.resolve();

self.addEventListener('message', ({ data }) => {
  queue = queue.then(async () => {
    try {
      const result = await OPERATIONS[data.operation](data.input);
      const bitmaps = Object.values(result).filter((v) => v instanceof ImageBitmap);
      self.postMessage({ id: data.id, result }, bitmaps);
    } catch (err) {
      self.postMessage({ id: data.id, error: err?.message ?? String(err) });
    }
  });
});
