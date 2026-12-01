/**
 * Before/after image comparison: the translated image is the base layer, the original is drawn on
 * top and clipped to the left of the divider. A transparent full-size <input type="range"> drives
 * the divider, so dragging anywhere, arrow keys, Home/End and screen readers all work natively.
 * If the original cannot be loaded (e.g. the source URL is gone) only the translated image shows.
 */
import { h } from './dom-helpers.js';

/**
 * @param {{beforeUrl: string|null, afterUrl: string, beforeLabel?: string, afterLabel?: string, onOpen?: () => void}} opts
 */
export function createBeforeAfterSlider({ beforeUrl, afterUrl, beforeLabel = 'Original', afterLabel = 'Translated', onOpen }) {
  const root = h('div', { class: 'tl-compare' });
  root.style.setProperty('--pos', '50%');
  const after = h('img', { class: 'tl-compare-after', src: afterUrl, alt: `${afterLabel} image` });
  const range = h('input', {
    type: 'range', class: 'tl-compare-range', min: '0', max: '100', step: '1', value: '50',
    'aria-label': `Comparison divider: left shows ${beforeLabel.toLowerCase()}, right shows ${afterLabel.toLowerCase()}`,
    'aria-valuetext': `${beforeLabel} 50%`,
  });
  const note = h('p', { class: 'field-note warn', hidden: true }, 'The original image could not be loaded, so only the translated image is shown.');

  function setPos(value) {
    const v = Math.min(100, Math.max(0, Number(value)));
    root.style.setProperty('--pos', `${v}%`);
    range.setAttribute('aria-valuetext', `${beforeLabel} ${Math.round(v)}%`);
  }
  range.addEventListener('input', () => setPos(range.value));

  const layers = [after];
  if (beforeUrl) {
    const before = h('img', {
      class: 'tl-compare-before', src: beforeUrl, alt: `${beforeLabel} image`,
      onError: () => { root.classList.add('tl-compare-single'); note.hidden = false; },
    });
    layers.push(before,
      h('span', { class: 'tl-compare-tag tl-tag-before', 'aria-hidden': 'true' }, beforeLabel),
      h('span', { class: 'tl-compare-tag tl-tag-after', 'aria-hidden': 'true' }, afterLabel),
      h('span', { class: 'tl-compare-divider', 'aria-hidden': 'true' }, h('span', { class: 'tl-compare-knob' }, '⟷')),
      range);
  } else {
    root.classList.add('tl-compare-single');
  }
  root.append(...layers);
  if (onOpen) {
    root.append(h('button', {
      type: 'button', class: 'tl-compare-zoom icon-btn', 'aria-label': 'Open full size', title: 'Open full size', onClick: onOpen,
    }, '⤢'));
  }
  return h('div', { class: 'stack tl-compare-wrap' }, root, note);
}
