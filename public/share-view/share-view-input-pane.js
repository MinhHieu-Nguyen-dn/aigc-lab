/**
 * Left pane of the share viewer: per run group, the shared inputs (prompt, negative prompt,
 * params as a key/value list with videoParams flattened, references as a thumbnail grid).
 * Only keys present in the snapshot are shown; all text goes through textContent.
 */
import { h } from '../modules/dom-helpers.js';
import { mediaCaption } from '../modules/media-lightbox.js';
import { safeAssetUrl, mediaKind, createPaneGallery, mediaTile } from './share-view-media.js';
import { groupHeader } from './share-view-group-header.js';

const PARAM_LABELS = {
  mode: 'Mode', size: 'Size', n: 'Số ảnh', seed: 'Seed', promptExtend: 'Prompt extend',
  resolution: 'Resolution', duration: 'Duration', aspectRatio: 'Aspect ratio', audio: 'Audio',
  ratio: 'Aspect ratio', watermark: 'Watermark',
};

const humanize = (key) => PARAM_LABELS[key] ?? String(key).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

function formatParam(key, value) {
  if (value === null || value === undefined || value === '') return key === 'seed' ? 'random' : '—';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (key === 'duration' && typeof value === 'number') return `${value} s`;
  if (key === 'mode') return String(value).toUpperCase();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** [label, text] rows; nested videoParams are flattened into the same list. */
export function paramRows(params) {
  if (!params || typeof params !== 'object') return [];
  const rows = [];
  for (const [key, value] of Object.entries(params)) {
    if (key === 'videoParams' && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value)) rows.push([humanize(k), formatParam(k, v)]);
    } else {
      rows.push([humanize(key), formatParam(key, value)]);
    }
  }
  return rows;
}

function renderRefs(refs, gallery) {
  const tiles = refs.map((ref, i) => {
    const url = safeAssetUrl(ref?.url);
    const label = String(ref?.label ?? `Reference ${i + 1}`);
    const kind = mediaKind(ref?.media);
    const caption = mediaCaption(ref?.filename ? String(ref.filename) : '', ref?.bytes);
    return h('figure', { class: 'share-ref' },
      url
        ? mediaTile({ url, kind, label, onOpen: gallery.add({ url, kind, title: label, caption, filename: ref?.filename ? String(ref.filename) : undefined }) })
        : h('div', { class: 'share-media share-media-missing muted small' }, 'Không còn'),
      h('figcaption', { class: 'small' }, h('strong', {}, label), caption ? h('span', { class: 'muted block' }, caption) : null));
  });
  return h('div', { class: 'share-ref-grid' }, tiles);
}

function renderInputs(inputs, gallery) {
  const parts = [];
  if (typeof inputs.prompt === 'string') {
    parts.push(h('div', {}, h('span', { class: 'field-label' }, 'Prompt'), h('pre', { class: 'text-block share-text' }, inputs.prompt || '(trống)')));
  }
  if (typeof inputs.negativePrompt === 'string' && inputs.negativePrompt) {
    parts.push(h('div', {}, h('span', { class: 'field-label' }, 'Negative prompt'), h('pre', { class: 'text-block share-text' }, inputs.negativePrompt)));
  }
  const rows = paramRows(inputs.params);
  if (rows.length) {
    parts.push(h('div', {}, h('span', { class: 'field-label' }, 'Params'),
      h('dl', { class: 'metrics share-params' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]))));
  }
  if (Array.isArray(inputs.refs)) {
    parts.push(h('div', {}, h('span', { class: 'field-label' }, 'References'),
      inputs.refs.length ? renderRefs(inputs.refs, gallery) : h('p', { class: 'muted small' }, 'Không có reference.')));
  }
  return parts.length ? parts : [h('p', { class: 'muted small' }, 'Không có input được chia sẻ.')];
}

/** @param {object[]} groups snapshot groups (already validated as an array) */
export function renderInputPane(groups) {
  const gallery = createPaneGallery();
  return groups.map((group, i) => h('section', { class: 'share-group stack' },
    groupHeader(group, i),
    renderInputs(group?.inputs && typeof group.inputs === 'object' ? group.inputs : {}, gallery)));
}
