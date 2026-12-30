/**
 * Inputs of the transparency check and pixel diff tools. They are kept in memory while the app is
 * open, so a result card can hand its image over and Back / Forward does not lose what was picked.
 * A source is { name, url } for an image this app already serves, or { name, file } for a picked file.
 */
import { openView } from './navigation-controller.js';

export const checkSources = {
  image: null,
  before: null,
  after: null,
  references: [], // possible "before" images of the task the "after" image came from
};

/**
 * Image references of a run, numbered as they were sent to the model. A reference deleted since
 * the run stays listed; reading it then reports why it cannot be loaded.
 */
export function referenceSources(refs) {
  return (Array.isArray(refs) ? refs : [])
    .map((ref, i) => ({ name: `#${i + 1} ${ref?.filename ?? ''}`.trim(), url: ref?.url, kind: ref?.media ?? 'image' }))
    .filter(({ url, kind }) => url && kind === 'image')
    .map(({ name, url }) => ({ name, url }));
}

export function openInTransparencyCheck(source) {
  checkSources.image = source;
  return openView('transparency-check');
}

/** `references` come from referenceSources(); the first one becomes "before" and can be changed. */
export function openInPixelDiff(source, references = []) {
  Object.assign(checkSources, { after: source, before: references[0] ?? null, references });
  return openView('pixel-diff');
}

/** The original bytes of a source; nothing on the way re-encodes them. */
export async function readSource(source) {
  if (source.file) return source.file;
  const res = await fetch(source.url);
  // The deployed site answers expired files with a placeholder picture and this header.
  if (res.headers.get('x-asset-expired')) throw new Error('Ảnh này đã hết hạn lưu trữ và không còn trên máy chủ.');
  if (!res.ok) throw new Error(`Không tải được ảnh (HTTP ${res.status}).`);
  return res.blob();
}
