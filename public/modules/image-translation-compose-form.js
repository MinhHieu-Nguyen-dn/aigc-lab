/**
 * Image Translation compose panel: model picker, public image URL with live preview, source/target
 * language (with swap), Aidge options, optional glossary, cost hint and the submit button.
 * The draft survives leaving and re-opening the view. Submitting POSTs /api/translations/image
 * and hands the 202 job to `onSubmitted`.
 */
import { h, button } from './dom-helpers.js';
import { api } from './api-client.js';
import { reportError, showToast } from './toast-notifications.js';
import { languageSelect, isHttpUrl, switchField } from './aidge-shared-widgets.js';
import { createTranslationModelPicker } from './translation-model-picker.js';
import { createTranslationFileUploadField } from './translation-file-upload-field.js';

const PRICE_PER_IMAGE = 0.013;
const MAX_SIDE = 4000;

/** Draft kept for the session so switching views does not lose the form. */
const draft = {
  model: '', imageUrl: '', sourceLanguage: 'auto', targetLanguage: '', useImageEditor: true,
  includingProductArea: false, translatingBrandInTheProduct: false, glossary: '',
};

/** Switch bound to a draft key. */
const draftSwitch = (key, label, hint) => switchField({ checked: draft[key], label, hint, onChange: (v) => { draft[key] = v; } });

export function createImageTranslationComposeForm({ languages, onSubmitted }) {
  const modelPicker = createTranslationModelPicker({ id: 'tl-image-model', kind: 'image', initial: draft.model, onChange: (key) => { draft.model = key; } });
  const urlInput = h('input', {
    type: 'url', id: 'tl-image-url', value: draft.imageUrl, placeholder: 'https://example.com/product.jpg',
    autocomplete: 'off', spellcheck: false, inputmode: 'url', 'aria-describedby': 'tl-image-url-note',
  });
  const previewImg = h('img', { alt: 'Preview of the source image' });
  const previewState = h('span', { class: 'tl-preview-state muted small' });
  const preview = h('div', { class: 'tl-preview', 'data-state': 'empty' }, previewImg, previewState);

  const source = languageSelect({ id: 'tl-image-source', label: 'Source language', onChange: (v) => { draft.sourceLanguage = v; validate(); } });
  const target = languageSelect({ id: 'tl-image-target', label: 'Target language', onChange: (v) => { draft.targetLanguage = v; validate(); } });
  source.setOptions(languages?.source);
  target.setOptions(languages?.target, 'Choose a language…');
  source.select.value = draft.sourceLanguage;
  if (!source.select.value && source.select.options.length) source.select.value = source.select.options[0].value;
  target.select.value = draft.targetLanguage;

  const swapBtn = h('button', {
    type: 'button', class: 'tl-swap', 'aria-label': 'Swap source and target languages', title: 'Swap languages', onClick: swap,
  }, '⇄');
  const glossary = h('textarea', {
    id: 'tl-glossary', rows: 3, maxlength: 2000, value: draft.glossary, placeholder: 'Terminology passed to Aidge as-is (max 2000 characters)',
    onInput: () => { draft.glossary = glossary.value; },
  });
  const message = h('p', { class: 'field-note', 'aria-live': 'polite' });
  const submitBtn = button('Translate image', null, { variant: 'primary tl-submit', type: 'submit' });
  let busy = false;
  let previewToken = 0;
  const upload = createTranslationFileUploadField({ kind: 'image', urlInput, onBusyChange: () => validate(), onUploaded: () => { loadPreview(); validate(); } });

  function swap() {
    const s = source.select.value;
    const t = target.select.value;
    if (s === 'auto' || !t) return;
    if (![...source.select.options].some((o) => o.value === t) || ![...target.select.options].some((o) => o.value === s)) {
      showToast('These languages cannot be swapped (not supported in both directions).', 'info');
      return;
    }
    source.select.value = t; target.select.value = s;
    draft.sourceLanguage = t; draft.targetLanguage = s;
    validate();
  }

  function validate() {
    const url = urlInput.value.trim();
    const s = source.select.value;
    const t = target.select.value;
    swapBtn.disabled = s === 'auto' || !t;
    let problem = '';
    if (!url) problem = upload ? 'Paste a public image URL or upload a file to start.' : 'Paste a public image URL to start.';
    else if (!isHttpUrl(url)) problem = 'The URL must start with http:// or https://.';
    else if (!t) problem = 'Choose a target language.';
    else if (s === t) problem = 'Source and target languages must differ.';
    message.textContent = problem;
    message.classList.toggle('error', Boolean(problem) && Boolean(url));
    submitBtn.disabled = busy || Boolean(upload?.isUploading()) || Boolean(problem);
  }

  function loadPreview() {
    const url = urlInput.value.trim();
    draft.imageUrl = url;
    const token = ++previewToken;
    if (!isHttpUrl(url)) { preview.dataset.state = 'empty'; previewImg.removeAttribute('src'); previewState.textContent = 'Preview appears here'; return; }
    preview.dataset.state = 'loading';
    previewState.textContent = 'Loading preview…';
    previewImg.onload = () => {
      if (token !== previewToken) return;
      const { naturalWidth: w, naturalHeight: hgt } = previewImg;
      preview.dataset.state = w > MAX_SIDE || hgt > MAX_SIDE ? 'warn' : 'ok';
      previewState.textContent = `${w} × ${hgt}px${w > MAX_SIDE || hgt > MAX_SIDE ? ' — larger than 4000px, Aidge may reject it' : ''}`;
    };
    previewImg.onerror = () => {
      if (token !== previewToken) return;
      preview.dataset.state = 'error';
      previewState.textContent = 'Could not load this URL in the browser. Aidge may still reach it if it is public.';
    };
    previewImg.src = url;
  }

  let previewDebounce = null;
  urlInput.addEventListener('input', () => {
    validate();
    clearTimeout(previewDebounce);
    previewDebounce = setTimeout(loadPreview, 350);
  });

  async function submit() {
    validate();
    if (submitBtn.disabled) return;
    busy = true;
    submitBtn.disabled = true;
    submitBtn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Submitting…');
    const body = {
      imageUrl: urlInput.value.trim(), sourceLanguage: source.select.value, targetLanguage: target.select.value,
      useImageEditor: draft.useImageEditor, includingProductArea: draft.includingProductArea,
      translatingBrandInTheProduct: draft.translatingBrandInTheProduct,
    };
    if (draft.glossary.trim()) body.glossary = draft.glossary.trim();
    // Without a loaded catalog the key is empty and the server picks its default image model.
    if (modelPicker.value()) body.model = modelPicker.value();
    try {
      const job = await api.post('/api/translations/image', body);
      showToast('Translation started', 'success');
      onSubmitted(job);
    } catch (err) {
      reportError(err, 'Could not start translation');
    } finally {
      busy = false;
      submitBtn.replaceChildren('Translate image');
      validate();
    }
  }

  const form = h('form', { class: 'panel stack tl-compose', 'aria-labelledby': 'tl-image-compose-title', onSubmit: (e) => { e.preventDefault(); void submit(); } },
    h('h2', { id: 'tl-image-compose-title', class: 'tl-panel-title' }, 'Compose'),
    modelPicker.field,
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'tl-image-url' }, 'Image URL'),
      urlInput,
      h('p', { class: 'field-note', id: 'tl-image-url-note' },
        'Aidge downloads this URL, so it must be publicly reachable. PNG, JPG, JPEG, BMP or WEBP, up to 4000px per side and 10 MB.'),
      upload?.element),
    preview,
    h('div', { class: 'tl-lang-row' }, source.field, swapBtn, target.field),
    h('fieldset', { class: 'tl-options' },
      h('legend', { class: 'field-label' }, 'Options'),
      draftSwitch('useImageEditor', 'Use image editor', 'Re-renders translated text in the original style.'),
      draftSwitch('includingProductArea', 'Include product area', 'Also translate text printed on the product itself.'),
      draftSwitch('translatingBrandInTheProduct', 'Translate brand in product', 'Off keeps brand names untouched.')),
    h('details', { class: 'tl-glossary', open: Boolean(draft.glossary) },
      h('summary', {}, 'Glossary (optional)'),
      h('label', { class: 'field' }, h('span', { class: 'field-note' }, 'Terms that must be translated a specific way.'), glossary)),
    h('div', { class: 'tl-submit-row' },
      h('span', { class: 'tl-cost-hint' }, h('strong', {}, `$${PRICE_PER_IMAGE}`), ' per image'),
      submitBtn),
    message);

  loadPreview();
  validate();
  return { element: form, dispose: () => clearTimeout(previewDebounce) };
}
