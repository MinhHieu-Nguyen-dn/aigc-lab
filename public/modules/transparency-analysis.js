/**
 * Alpha statistics and views of a decoded image (pure). Works on the alpha plane alone (one byte
 * per pixel), so nothing here depends on the colours, which canvas may round at low alpha.
 */

/** A pixel this opaque belongs to the subject; low alpha right next to it is normal edge smoothing. */
const SUBJECT_ALPHA = 128;
const EDGE_RADIUS = 2;

/** Alpha up to this is nearly invisible; alpha from OPAQUE_LOOK up looks solid. */
const FAINT_MAX = 32;
const OPAQUE_LOOK = 224;

/** Copy the alpha bytes out of RGBA data. */
export function alphaPlane(rgba) {
  const alpha = new Uint8Array(rgba.length >> 2);
  for (let i = 0, p = 3; i < alpha.length; i++, p += 4) alpha[i] = rgba[p];
  return alpha;
}

/**
 * Pixel counts: fully transparent (0), semi-transparent (1 to 254) and opaque (255). Of the
 * semi-transparent ones, `faint` is nearly invisible and `partial` is visibly see-through.
 */
export function countAlpha(alpha) {
  let transparent = 0;
  let opaque = 0;
  let faint = 0;
  let partial = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] === 0) transparent++;
    else if (alpha[i] === 255) opaque++;
    else if (alpha[i] <= FAINT_MAX) faint++;
    else if (alpha[i] < OPAQUE_LOOK) partial++;
  }
  return { total: alpha.length, transparent, semi: alpha.length - transparent - opaque, opaque, faint, partial };
}

/** Grow a 0/1 mask by `radius` pixels in every direction (square neighbourhood). */
export function dilateMask(mask, width, height, radius) {
  const rows = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const start = y * width;
    for (let x = 0, left = 0; x < width; x++, left--) {
      if (mask[start + x]) left = radius + 1;
      if (left > 0) rows[start + x] = 1;
    }
    for (let x = width - 1, left = 0; x >= 0; x--, left--) {
      if (mask[start + x]) left = radius + 1;
      if (left > 0) rows[start + x] = 1;
    }
  }
  const out = new Uint8Array(mask.length);
  // One counter per column keeps the walk row by row, which is much faster on large images.
  for (const down of [true, false]) {
    const left = new Int32Array(width);
    for (let step = 0; step < height; step++) {
      const start = (down ? step : height - 1 - step) * width;
      for (let x = 0; x < width; x++) {
        if (rows[start + x]) left[x] = radius + 1;
        if (left[x] > 0) { out[start + x] = 1; left[x]--; }
      }
    }
  }
  return out;
}

/** Mask of pixels at or next to the subject, where low alpha is expected. */
export function subjectNeighbourhood(alpha, width, height) {
  const subject = new Uint8Array(alpha.length);
  for (let i = 0; i < alpha.length; i++) if (alpha[i] >= SUBJECT_ALPHA) subject[i] = 1;
  return dilateMask(subject, width, height, EDGE_RADIUS);
}

/** Stray low-alpha pixels: alpha from 1 to `ceiling`, away from the subject's own edge. */
export function findHaze(alpha, nearSubject, ceiling) {
  const mask = new Uint8Array(alpha.length);
  let count = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] > 0 && alpha[i] <= ceiling && !nearSubject[i]) { mask[i] = 1; count++; }
  }
  return { mask, count };
}

/** Alpha as an opaque greyscale image: black is transparent, white is opaque. */
export function renderAlphaMask(alpha) {
  const out = new Uint8ClampedArray(alpha.length * 4);
  for (let i = 0, p = 0; i < alpha.length; i++, p += 4) {
    out[p] = out[p + 1] = out[p + 2] = alpha[i];
    out[p + 3] = 255;
  }
  return out;
}

/**
 * Magenta marks over the stray pixels. On large images each mark grows a little, otherwise a
 * single pixel would vanish when the picture is shown scaled down.
 */
export function renderHazeMarks(mask, width, height) {
  const radius = Math.min(4, Math.floor(Math.max(width, height) / 700));
  const marks = radius ? dilateMask(mask, width, height, radius) : mask;
  const out = new Uint8ClampedArray(mask.length * 4);
  for (let i = 0, p = 0; i < marks.length; i++, p += 4) {
    if (!marks[i]) continue;
    out[p] = 255;
    out[p + 2] = 200;
    out[p + 3] = 255;
  }
  return out;
}
