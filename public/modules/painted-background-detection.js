/**
 * Finds a background that was painted into an opaque image instead of being transparent (pure):
 * a fake checkerboard, or one solid colour such as white. Both are judged from the outer band of
 * the picture, where the background is, so the subject in the middle does not matter.
 */

const BAND = 0.12; // share of each side looked at
const LINES_PER_BAND = 12;
const NEUTRAL_SPREAD = 16; // max channel difference that still counts as grey
const MIN_LUMA_GAP = 6; // two greys closer than this cannot be told from noise
const SOLID_TOLERANCE = 10;
const SOLID_SHARE = 0.9;
const WHITE_MIN = 245;

/** Evenly spaced line positions inside the band at both ends of `size`. */
function bandPositions(size) {
  const depth = Math.max(1, Math.round(size * BAND));
  const count = Math.min(LINES_PER_BAND, depth);
  const near = Array.from({ length: count }, (_, i) => Math.floor(((i + 0.5) * depth) / count));
  return [...new Set([...near, ...near.map((p) => size - 1 - p)])];
}

/** Luma along rows or columns of the band; -1 where the pixel is coloured or not opaque. */
function greyLines(rgba, width, height, horizontal) {
  const length = horizontal ? width : height;
  return bandPositions(horizontal ? height : width).map((pos) => {
    const line = new Int16Array(length);
    for (let i = 0; i < length; i++) {
      const p = (horizontal ? pos * width + i : i * width + pos) * 4;
      const [r, g, b] = [rgba[p], rgba[p + 1], rgba[p + 2]];
      const grey = rgba[p + 3] >= 250 && Math.max(r, g, b) - Math.min(r, g, b) <= NEUTRAL_SPREAD;
      line[i] = grey ? Math.round((r + g + b) / 3) : -1;
    }
    return line;
  });
}

/** The two most common grey levels, at least MIN_LUMA_GAP apart, or null. */
function twoGreys(lines) {
  const histogram = new Float64Array(256);
  let samples = 0;
  for (const line of lines) for (const v of line) { samples++; if (v >= 0) histogram[v]++; }
  const smooth = histogram.map((_, i) => histogram[i - 2 < 0 ? 0 : i - 2] / 2 + histogram[i] + histogram[Math.min(255, i + 2)] / 2
    + (histogram[i - 1] ?? 0) + (histogram[i + 1] ?? 0));
  const first = smooth.indexOf(Math.max(...smooth));
  let second = -1;
  for (let i = 0; i < 256; i++) {
    if (Math.abs(i - first) >= MIN_LUMA_GAP && (second < 0 || smooth[i] > smooth[second])) second = i;
  }
  if (smooth[second] < samples * 0.1) return null;
  return { low: Math.min(first, second), high: Math.max(first, second) };
}

/** +1 for the light grey, -1 for the dark one, 0 for anything else. */
function classify(line, { low, high }) {
  const reach = (high - low) / 2 + 2;
  return Int8Array.from(line, (v) => {
    if (v < 0) return 0;
    if (Math.abs(v - high) < Math.abs(v - low)) return Math.abs(v - high) <= reach ? 1 : 0;
    return Math.abs(v - low) <= reach ? -1 : 0;
  });
}

/** How often pixels `lag` apart agree: 1 always the same grey, -1 always the other one. */
function agreement(signs, lag) {
  let sum = 0;
  let pairs = 0;
  let possible = 0;
  for (const s of signs) {
    for (let i = 0; i + lag < s.length; i++) {
      const product = s[i] * s[i + lag];
      if (product) { sum += product; pairs++; }
    }
    possible += Math.max(0, s.length - lag);
  }
  return pairs >= possible * 0.4 ? sum / pairs : 0;
}

/** Square size when the greys alternate regularly along these lines, else 0. */
function alternation(signs, length) {
  const maxLag = Math.min(256, Math.floor(length / 5));
  const scores = [];
  for (let lag = 3; lag <= maxLag; lag++) scores.push(agreement(signs, lag));
  const best = Math.min(...scores, 0);
  if (best > -0.5) return 0;
  // Every odd multiple of the square size scores alike; the smallest one is the square itself.
  let i = scores.findIndex((s) => s <= best + 0.12);
  while (i + 1 < scores.length && scores[i + 1] < scores[i]) i++;
  const cell = i + 3;
  return agreement(signs, cell * 2) >= 0.4 ? cell : 0;
}

/** @returns {{cell: number}|null} the painted checkerboard's square size in pixels */
export function detectPaintedCheckerboard(rgba, width, height) {
  if (Math.min(width, height) < 24) return null;
  const rows = greyLines(rgba, width, height, true);
  const columns = greyLines(rgba, width, height, false);
  const greys = twoGreys([...rows, ...columns]);
  if (!greys) return null;
  const across = alternation(rows.map((l) => classify(l, greys)), width);
  // Stripes alternate in one direction only; a checkerboard does in both, with similar squares.
  const down = across ? alternation(columns.map((l) => classify(l, greys)), height) : 0;
  if (!down || Math.max(across, down) > Math.min(across, down) * 1.6) return null;
  return { cell: Math.round((across + down) / 2) };
}

/** @returns {{rgb: number[], white: boolean}|null} the colour filling the image border */
export function detectSolidBackground(rgba, width, height) {
  const border = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) border.push(y * width, y * width + width - 1);
  const rgb = [0, 1, 2].map((c) => border.map((i) => rgba[i * 4 + c]).sort((a, b) => a - b)[border.length >> 1]);
  const matching = border.filter((i) => rgba[i * 4 + 3] >= 250
    && rgb.every((v, c) => Math.abs(rgba[i * 4 + c] - v) <= SOLID_TOLERANCE)).length;
  if (matching < border.length * SOLID_SHARE) return null;
  return { rgb, white: Math.min(...rgb) >= WHITE_MIN };
}
