/**
 * "Upload a file" option under a translation URL input. The server hosts the file for 72 hours and
 * returns a link, which is put into the URL input, so submitting works the same as a pasted URL.
 * Only offered when the server advertises it (Bun with R2 configured, or the Worker); otherwise `create` returns null.
 */
import { h, button } from './dom-helpers.js';
import { api, enc } from './api-client.js';
import { state } from './app-state.js';

const PICK_LABEL = 'Upload a file…';
const IDLE_NOTE = 'Or upload from this computer: it is stored in your Cloudflare R2 and Aidge gets a link that works for 72 hours.';
const KINDS = {
  image: { accept: '.png,.jpg,.jpeg,.bmp,.webp', maxMb: 10 },
  video: { accept: '.mp4,.mov', maxMb: 200 },
};

/** Workers take the raw file body (streams into R2); Bun takes multipart. */
function postFile(kind, file) {
  if (state.capabilities.translationUpload === 'raw') {
    return api.post(`/api/translation-uploads/${kind}?filename=${enc(file.name)}`, file);
  }
  const form = new FormData();
  form.append('file', file);
  return api.post(`/api/translation-uploads/${kind}`, form);
}

/**
 * `onBusyChange` runs when an upload starts or ends; `onUploaded` after the link is in `urlInput`.
 * A result that arrives after the form has left the page is dropped.
 */
export function createTranslationFileUploadField({ kind, urlInput, onBusyChange, onUploaded }) {
  if (!state.capabilities?.translationUpload) return null;
  const { accept } = KINDS[kind];
  const maxMb = state.capabilities.translationUploadMaxMb?.[kind] ?? KINDS[kind].maxMb;
  const status = h('p', { class: 'field-note', 'aria-live': 'polite' }, IDLE_NOTE);
  const picker = h('input', { type: 'file', accept, hidden: true });
  const pickBtn = button(PICK_LABEL, () => picker.click());
  const element = h('div', { class: 'tl-upload' }, pickBtn, picker, status);
  let uploading = false;

  function say(text, isError = false) {
    status.textContent = text;
    status.classList.toggle('error', isError);
  }

  function setUploading(on) {
    uploading = on;
    pickBtn.disabled = on;
    urlInput.disabled = on;
    pickBtn.replaceChildren(...(on ? [h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Uploading…'] : [PICK_LABEL]));
    onBusyChange();
  }

  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.value = ''; // so picking the same file again still fires `change`
    if (!file || uploading) return;
    if (file.size > maxMb * 1024 * 1024) { say(`${file.name} is larger than ${maxMb} MB.`, true); return; }
    say(`Uploading ${file.name}…`);
    setUploading(true);
    try {
      const { url } = await postFile(kind, file);
      if (!element.isConnected) return;
      setUploading(false);
      urlInput.value = url;
      say(`Uploaded ${file.name}. The link above works for 72 hours.`);
      onUploaded();
    } catch (err) {
      setUploading(false);
      say(err?.message ?? 'Upload failed', true);
    }
  });
  // Typing another URL makes the "Uploaded …" line stale.
  urlInput.addEventListener('input', () => say(IDLE_NOTE));

  return { element, isUploading: () => uploading };
}
