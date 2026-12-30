/**
 * Loads one input of an image check tool: source -> bytes -> worker slot, with its drop box kept
 * in step. Only the newest request for a slot counts; older ones finishing late are ignored.
 */
import { createImageDropInput } from './image-drop-input.js';
import { checkSources, readSource } from './image-check-sources.js';

/**
 * @param {{slot: 'image'|'before'|'after', label: string, worker: object, onChange: () => void}} opts
 *   `onChange` runs when the loaded image changes, including when it becomes null.
 */
export function createImageSlot({ slot, label, worker, onChange }) {
  let image = null; // { name, url, bytes, width, height, format, hasAlphaChannel }
  let request = 0;
  let failed = false;
  const input = createImageDropInput({ label, onFile: (file) => void set({ name: file.name, file }) });

  function drop() {
    if (image) URL.revokeObjectURL(image.url);
    image = null;
  }

  async function set(source) {
    const mine = ++request;
    checkSources[slot] = source;
    failed = false;
    drop();
    if (!source) input.showEmpty(); else input.showLoading(source.name);
    onChange();
    if (!source) return;
    try {
      const blob = await readSource(source);
      if (mine !== request) return;
      const info = await worker.request('load', { slot, blob });
      if (mine !== request) return;
      image = { ...info, name: source.name, bytes: blob.size, url: URL.createObjectURL(blob) };
      input.showImage(image);
      onChange();
    } catch (err) {
      if (mine !== request) return;
      failed = true;
      input.showError(err.message);
      onChange();
    }
  }

  return {
    element: input.element,
    set,
    image: () => image,
    /** A source was chosen and has not failed to load. */
    usable: () => Boolean(checkSources[slot]) && !failed,
    dispose() { request++; drop(); },
  };
}
