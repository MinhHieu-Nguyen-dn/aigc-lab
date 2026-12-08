/**
 * Video Translation compose panel: model picker, public video URL with a <video> preview, capability toggles
 * (Speech / Visual, at least one), languages filtered by the selected capabilities, speech and
 * visual options shown only for their capability, limits and a per-second price estimate.
 * The draft survives leaving the view. Submitting POSTs /api/translations/video.
 */
import { h, button } from './dom-helpers.js';
import { api } from './api-client.js';
import { reportError, showToast } from './toast-notifications.js';
import { languageSelect, isHttpUrl, switchField, formatUsd } from './aidge-shared-widgets.js';
import { createTranslationModelPicker } from './translation-model-picker.js';
import { createTranslationFileUploadField } from './translation-file-upload-field.js';

const PRICE = { speech: 0.015, visual: 0.024, both: 0.039 };
const MAX_SECONDS = 180;
const SUBTITLE_MODES = [['erase', 'Erase'], ['replace', 'Replace'], ['none', 'None']];

const draft = {
  model: '', videoUrl: '', capabilities: ['speech'], sourceLanguage: '', targetLanguage: '', subtitleMode: 'erase',
  eraseOnly: false, removeLogo: false, enableQualityCheck: false,
};

const pricePerSecond = (caps) => (caps.length === 2 ? PRICE.both : PRICE[caps[0]] ?? 0);
/** A language qualifies when it supports every selected capability (missing list = no restriction). */
const supports = (lang, caps) => !Array.isArray(lang?.capabilities) || caps.every((c) => lang.capabilities.includes(c));

/** Segmented toggle buttons (aria-pressed); `isOn` decides which are active after each pick. */
function segmented({ label, options, isOn, onPick }) {
  const buttons = options.map(([value, text]) => h('button', { type: 'button', class: 'segment', onClick: () => { onPick(value); sync(); } }, text));
  function sync() {
    buttons.forEach((b, i) => {
      const on = isOn(options[i][0]);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  sync();
  return h('div', { class: 'field' }, h('span', { class: 'field-label' }, label),
    h('div', { class: 'segmented tl-segmented', role: 'group', 'aria-label': label }, buttons));
}

export function createVideoTranslationComposeForm({ languages, onSubmitted }) {
  const modelPicker = createTranslationModelPicker({ id: 'tl-video-model', kind: 'video', initial: draft.model, onChange: (key) => { draft.model = key; } });
  const urlInput = h('input', {
    type: 'url', id: 'tl-video-url', value: draft.videoUrl, placeholder: 'https://example.com/clip.mp4',
    autocomplete: 'off', spellcheck: false, inputmode: 'url', 'aria-describedby': 'tl-video-url-note',
  });
  const video = h('video', { controls: true, preload: 'metadata', muted: true, playsinline: true, 'aria-label': 'Preview of the source video' });
  const previewState = h('span', { class: 'tl-preview-state muted small' });
  const preview = h('div', { class: 'tl-preview tl-preview-video', 'data-state': 'empty' }, video, previewState);
  const source = languageSelect({ id: 'tl-video-source', label: 'Source language', onChange: (v) => { draft.sourceLanguage = v; validate(); } });
  const target = languageSelect({ id: 'tl-video-target', label: 'Target language', onChange: (v) => { draft.targetLanguage = v; validate(); } });
  const speechBox = h('fieldset', { class: 'tl-options' }, h('legend', { class: 'field-label' }, 'Speech options'));
  const visualBox = h('fieldset', { class: 'tl-options' }, h('legend', { class: 'field-label' }, 'Visual options'));
  const priceHint = h('span', { class: 'tl-cost-hint' });
  const message = h('p', { class: 'field-note', 'aria-live': 'polite' });
  const submitBtn = button('Translate video', null, { variant: 'primary tl-submit', type: 'submit' });
  let duration = null;
  let busy = false;
  let debounce = null;
  const upload = createTranslationFileUploadField({ kind: 'video', urlInput, onBusyChange: () => validate(), onUploaded: () => { loadPreview(); validate(); } });

  const has = (cap) => draft.capabilities.includes(cap);
  const targetOptional = () => has('visual') && !has('speech') && draft.eraseOnly;

  function refreshLanguages() {
    source.setOptions((languages?.source ?? []).filter((l) => supports(l, draft.capabilities)), 'Choose a language…');
    target.setOptions((languages?.target ?? []).filter((l) => supports(l, draft.capabilities)), 'Choose a language…');
    source.select.value = draft.sourceLanguage;
    target.select.value = draft.targetLanguage;
    draft.sourceLanguage = source.select.value;
    draft.targetLanguage = target.select.value;
  }

  function refreshSections() {
    speechBox.hidden = !has('speech');
    visualBox.hidden = !has('visual');
    target.select.disabled = targetOptional();
    target.field.classList.toggle('tl-disabled', targetOptional());
    refreshLanguages();
    validate();
  }

  function validate() {
    const url = urlInput.value.trim();
    const rate = pricePerSecond(draft.capabilities);
    priceHint.replaceChildren(h('strong', {}, `$${rate}`), ' per second',
      duration ? ` · ≈ ${formatUsd(rate * duration, 2)} for ${Math.round(duration)} s` : '');
    let problem = '';
    if (!url) problem = upload ? 'Paste a public video URL or upload a file to start.' : 'Paste a public video URL to start.';
    else if (!isHttpUrl(url)) problem = 'The URL must start with http:// or https://.';
    else if (!draft.sourceLanguage) problem = 'Choose a source language.';
    else if (!targetOptional() && !draft.targetLanguage) problem = 'Choose a target language.';
    else if (!targetOptional() && draft.sourceLanguage === draft.targetLanguage) problem = 'Source and target languages must differ.';
    message.textContent = problem;
    message.classList.toggle('error', Boolean(problem) && Boolean(url));
    submitBtn.disabled = busy || Boolean(upload?.isUploading()) || Boolean(problem);
  }

  function loadPreview() {
    const url = urlInput.value.trim();
    draft.videoUrl = url;
    duration = null;
    if (!isHttpUrl(url)) { preview.dataset.state = 'empty'; video.removeAttribute('src'); video.load(); previewState.textContent = 'Preview appears here'; validate(); return; }
    preview.dataset.state = 'loading';
    previewState.textContent = 'Loading preview…';
    video.src = url;
  }
  video.addEventListener('loadedmetadata', () => {
    duration = Number.isFinite(video.duration) ? video.duration : null;
    const long = duration && duration > MAX_SECONDS;
    preview.dataset.state = long ? 'warn' : 'ok';
    previewState.textContent = duration ? `${Math.round(duration)} s${long ? ' — longer than 3 minutes, Aidge will reject it' : ''}` : 'Loaded';
    validate();
  });
  video.addEventListener('error', () => {
    if (!video.getAttribute('src')) return;
    preview.dataset.state = 'error';
    previewState.textContent = 'This browser cannot preview the URL. Aidge may still reach it if it is public.';
  });
  urlInput.addEventListener('input', () => { validate(); clearTimeout(debounce); debounce = setTimeout(loadPreview, 400); });

  async function submit() {
    validate();
    if (submitBtn.disabled) return;
    busy = true;
    submitBtn.disabled = true;
    submitBtn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Submitting…');
    const body = { videoUrl: urlInput.value.trim(), capabilities: [...draft.capabilities], sourceLanguage: draft.sourceLanguage };
    if (!targetOptional() && draft.targetLanguage) body.targetLanguage = draft.targetLanguage;
    if (has('speech') && draft.subtitleMode !== 'none') body.subtitleMode = draft.subtitleMode;
    // Without a loaded catalog the key is empty and the server picks its default video model.
    if (modelPicker.value()) body.model = modelPicker.value();
    if (has('visual')) Object.assign(body, { eraseOnly: draft.eraseOnly, removeLogo: draft.removeLogo, enableQualityCheck: draft.enableQualityCheck });
    try {
      const job = await api.post('/api/translations/video', body);
      showToast('Video translation started — processing takes about as long as the video.', 'success');
      onSubmitted(job);
    } catch (err) {
      reportError(err, 'Could not start video translation');
    } finally {
      busy = false;
      submitBtn.replaceChildren('Translate video');
      validate();
    }
  }

  speechBox.append(segmented({
    label: 'Subtitles', options: SUBTITLE_MODES, isOn: (v) => draft.subtitleMode === v,
    onPick: (v) => { draft.subtitleMode = v; },
  }), h('p', { class: 'field-note' }, 'Erase removes burnt-in subtitles, Replace swaps them for translated ones.'));
  visualBox.append(
    switchField({ checked: draft.eraseOnly, label: 'Erase only', hint: 'Remove on-screen text without adding a translation.', onChange: (v) => { draft.eraseOnly = v; refreshSections(); } }),
    switchField({ checked: draft.removeLogo, label: 'Remove logo', onChange: (v) => { draft.removeLogo = v; } }),
    switchField({ checked: draft.enableQualityCheck, label: 'Quality check', hint: 'Extra verification pass; may take longer.', onChange: (v) => { draft.enableQualityCheck = v; } }));

  const caps = segmented({
    label: 'Translate', options: [['speech', 'Speech'], ['visual', 'Visual text']], isOn: has,
    onPick: (cap) => {
      if (has(cap) && draft.capabilities.length === 1) { showToast('Keep at least one capability selected.', 'info'); return; }
      draft.capabilities = has(cap) ? draft.capabilities.filter((c) => c !== cap) : [...draft.capabilities, cap].sort();
      refreshSections();
    },
  });

  const form = h('form', { class: 'panel stack tl-compose', 'aria-labelledby': 'tl-video-compose-title', onSubmit: (e) => { e.preventDefault(); void submit(); } },
    h('h2', { id: 'tl-video-compose-title', class: 'tl-panel-title' }, 'Compose'),
    modelPicker.field,
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'tl-video-url' }, 'Video URL'), urlInput,
      h('p', { class: 'field-note', id: 'tl-video-url-note' }, 'Aidge downloads this URL, so it must be publicly reachable. MP4 or MOV, up to 200 MB and 3 minutes; processing takes about as long as the video.'),
      upload?.element),
    preview, caps,
    h('div', { class: 'tl-lang-row tl-lang-row-plain' }, source.field, target.field),
    speechBox, visualBox,
    h('div', { class: 'tl-submit-row' }, priceHint, submitBtn),
    message);
  refreshSections();
  loadPreview();
  return { element: form, dispose: () => clearTimeout(debounce) };
}
