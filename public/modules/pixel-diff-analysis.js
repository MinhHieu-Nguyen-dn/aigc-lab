/**
 * Pixel comparison of two RGBA images of the same size (pure). Colours are weighted by alpha
 * before they are compared, so colour hidden under full transparency does not count, while any
 * change of alpha itself does. A pixel's difference is its largest channel difference, 0 to 255.
 */

/**
 * @returns {{map: Uint8Array, histogram: number[], max: number, mean: number, psnr: number,
 *   channels: number}} `map` holds one difference per pixel. PSNR is over RGB when both images are
 *   opaque and over RGBA otherwise; it is Infinity for identical images.
 */
export function comparePixels(a, b) {
  if (a.length !== b.length) throw new Error('Images must have the same size to be compared');
  const map = new Uint8Array(a.length >> 2);
  const counts = new Float64Array(256);
  let squares = 0;
  let opaque = true;
  for (let i = 0, p = 0; i < map.length; i++, p += 4) {
    const alphaA = a[p + 3];
    const alphaB = b[p + 3];
    let worst = Math.abs(alphaA - alphaB);
    squares += worst * worst;
    if (alphaA !== 255 || alphaB !== 255) opaque = false;
    for (let c = p; c < p + 3; c++) {
      const valueA = alphaA === 255 ? a[c] : Math.round((a[c] * alphaA) / 255);
      const valueB = alphaB === 255 ? b[c] : Math.round((b[c] * alphaB) / 255);
      const d = Math.abs(valueA - valueB);
      squares += d * d;
      if (d > worst) worst = d;
    }
    map[i] = worst;
    counts[worst]++;
  }
  let sum = 0;
  let max = 0;
  counts.forEach((n, d) => { sum += n * d; if (n) max = d; });
  const channels = opaque ? 3 : 4;
  const mse = map.length ? squares / (map.length * channels) : 0;
  return {
    map, histogram: [...counts], max, mean: map.length ? sum / map.length : 0,
    psnr: mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse), channels,
  };
}

/** Pixels whose difference is above `threshold`, and the box around them (null when none). */
export function changedArea(map, width, height, threshold) {
  let changed = 0;
  let left = width;
  let right = -1;
  let top = -1;
  let bottom = -1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (map[i] <= threshold) continue;
      changed++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (top < 0) top = y;
      bottom = y;
    }
  }
  return { changed, box: changed ? { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } : null };
}

/** Yellow (just above the threshold) through red to purple (largest possible difference). */
function heatColour(t) {
  const stops = [[255, 225, 0], [255, 60, 0], [170, 0, 160]];
  const at = Math.min(t, 1) * 2;
  const i = Math.min(Math.floor(at), 1);
  return stops[i].map((v, c) => Math.round(v + (stops[i + 1][c] - v) * (at - i)));
}

/** Heatmap layer: coloured where the difference is above `threshold`, transparent elsewhere. */
export function renderHeatmap(map, threshold) {
  // The square root spreads out small differences, which are the common and hard-to-see ones.
  const colours = Array.from({ length: 256 }, (_, d) => heatColour(Math.sqrt(Math.max(0, d - threshold) / Math.max(1, 255 - threshold))));
  const out = new Uint8ClampedArray(map.length * 4);
  for (let i = 0, p = 0; i < map.length; i++, p += 4) {
    if (map[i] <= threshold) continue;
    const colour = colours[map[i]];
    out[p] = colour[0];
    out[p + 1] = colour[1];
    out[p + 2] = colour[2];
    out[p + 3] = 255;
  }
  return out;
}
