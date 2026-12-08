/**
 * Blind comparison helpers: a per-run stable shuffle of the results (seeded from the run id, so
 * the order survives polling and re-opening) and "Model A / B / C…" aliases in that order.
 * The on/off switch is shared by every run so a blind review can move from run to run.
 */

let blind = false;
export const isBlind = () => blind;
export const setBlind = (value) => { blind = Boolean(value); };

/** 32-bit FNV-1a hash of a string. */
function hash(text) {
  let x = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    x ^= text.charCodeAt(i);
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x;
}

/** Small deterministic PRNG (mulberry32) returning floats in [0, 1). */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** "A".."Z", then "AA", "AB"… */
export function aliasLetter(index) {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Results in display order with their alias. With blind off: original order, alias null.
 * With blind on: shuffled by the run id (results sorted by modelKey first so the shuffle does
 * not depend on server order), alias "Model A"…
 */
export function arrangeResults(run, blindOn = blind) {
  const results = run?.results ?? [];
  if (!blindOn) return results.map((result) => ({ result, alias: null }));
  const items = [...results].sort((a, b) => String(a.modelKey).localeCompare(String(b.modelKey)));
  const random = prng(hash(String(run.id)));
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items.map((result, i) => ({ result, alias: `Model ${aliasLetter(i)}` }));
}

/**
 * Error text safe to show under a blind alias. Server errors name the model ("<label> does not
 * support …") and upstream messages can name the provider, so blind mode shows a generic line.
 */
export function blindSafeError(result, alias) {
  if (!result?.error) return null;
  if (!alias) return result.error;
  return result.status === 'skipped'
    ? 'Not sent to the API: this model does not support the current inputs (details hidden in blind mode).'
    : 'Generation failed (details hidden in blind mode).';
}
