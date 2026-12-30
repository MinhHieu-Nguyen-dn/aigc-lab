/** Small UI pieces shared by the transparency check and pixel diff views. */
import { h } from './dom-helpers.js';

/** Row of exclusive buttons; `options` is [[id, label], …]. Returns { element, select, setDisabled }. */
export function createSegmented({ label, options, initial, onPick }) {
  const buttons = new Map(options.map(([id, text]) => [id, h('button', { type: 'button', class: 'segment', onClick: () => { select(id); onPick(id); } }, text)]));
  function select(id) {
    for (const [key, btn] of buttons) {
      btn.classList.toggle('active', key === id);
      btn.setAttribute('aria-pressed', String(key === id));
    }
  }
  function setDisabled(ids, disabled) {
    for (const id of ids) buttons.get(id).disabled = disabled;
  }
  select(initial);
  return { element: h('div', { class: 'segmented imgcheck-segmented', role: 'group', 'aria-label': label }, [...buttons.values()]), select, setDisabled };
}

/** Labelled slider with its value shown; `onInput` receives the number. */
export function createRange({ id, label, min, max, value, onInput }) {
  const output = h('output', { for: id, class: 'mono' }, String(value));
  const input = h('input', {
    id, type: 'range', min, max, step: 1, value,
    onInput: () => { output.textContent = input.value; onInput(Number(input.value)); },
  });
  return h('div', { class: 'field imgcheck-range' }, h('label', { for: id, class: 'field-label' }, label, ' ', output), input);
}

/** Definition list of [label, value, hint?] rows. */
export function renderStatRows(rows) {
  return h('dl', { class: 'metrics' }, rows.flatMap(([k, v, hint]) => [h('dt', { title: hint }, k), h('dd', { title: hint }, v)]));
}

/** Canvas that shows ImageBitmaps handed over by the worker. */
export function createBitmapCanvas(className = '') {
  const canvas = h('canvas', { class: className });
  const ctx = canvas.getContext('bitmaprenderer');
  return {
    canvas,
    show(bitmap) {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      ctx.transferFromImageBitmap(bitmap);
    },
    clear() { ctx.transferFromImageBitmap(null); },
  };
}
