/** Number formatting shared by the transparency check and pixel diff tools (pure). */

/** Share of `total` in percent; a tiny remainder never rounds to a misleading 0% or 100%. */
export function formatShare(count, total) {
  if (!total || count === 0) return '0%';
  if (count === total) return '100%';
  const percent = (count / total) * 100;
  if (percent < 0.01) return '< 0.01%';
  if (percent > 99.99) return '> 99.99%';
  return `${percent.toFixed(2)}%`;
}

export const formatCount = (n) => Number(n).toLocaleString('en-US');

export const toHex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
