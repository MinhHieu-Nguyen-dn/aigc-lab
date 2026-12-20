/**
 * Reference upload for video tasks: images (jpg/png/webp/bmp), videos (mp4/mov/webm, ≤200 MB;
 * ≤100 MB on Workers, whose request bodies are capped)
 * and audio (mp3/wav/m4a/aac, ≤15 MB), with an optional `role` ("ref" | "first_frame" |
 * "last_frame"; frames must be images). postRef picks raw-body streaming on Workers and
 * multipart on Bun; the server re-validates everything.
 */
import { showToast, reportError } from './toast-notifications.js';
import { describeResize, MAX_UPLOAD_BYTES, postRef } from './ref-upload.js';
import { state } from './app-state.js';

const MB = 1024 * 1024;
const MEDIA_RULES = {
  image: { exts: ['.jpg', '.jpeg', '.png', '.webp', '.bmp'], types: ['image/jpeg', 'image/png', 'image/webp', 'image/bmp'], max: MAX_UPLOAD_BYTES, names: 'jpg, png, webp or bmp' },
  video: { exts: ['.mp4', '.mov', '.webm'], types: ['video/mp4', 'video/quicktime', 'video/webm'], max: 200 * MB, names: 'mp4, mov or webm' },
  audio: { exts: ['.mp3', '.wav', '.m4a', '.aac'], types: ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/x-m4a', 'audio/aac'], max: 15 * MB, names: 'mp3, wav, m4a or aac' },
};

/** Workers (raw-body upload) reject request bodies over 100 MB; the Bun server takes 200 MB. */
const maxVideoBytes = () => (state.capabilities?.refUpload === 'raw' ? 100 * MB : MEDIA_RULES.video.max);

const acceptFor = (rule) => [...rule.types, ...rule.exts].join(',');
const extOf = (name) => { const m = /\.[a-z0-9]+$/i.exec(name ?? ''); return m ? m[0].toLowerCase() : ''; };
export const VIDEO_REF_ACCEPT = ['image', 'video', 'audio'].map((m) => acceptFor(MEDIA_RULES[m])).join(',');
export const FRAME_ACCEPT = acceptFor(MEDIA_RULES.image);

/** 'image' | 'video' | 'audio' for a supported file, else null. */
export function mediaOfFile(file) {
  for (const [media, rule] of Object.entries(MEDIA_RULES)) {
    if (rule.types.includes(file.type) || rule.exts.includes(extOf(file.name))) return media;
  }
  return null;
}

/** Media files (image/video/audio) from a DataTransfer, in their original order. */
export function mediaFilesFrom(dataTransfer) {
  return [...(dataTransfer?.files ?? [])].filter((f) => mediaOfFile(f) !== null);
}

/** Returns an error message or null. `imagesOnly` is used by the frame slots. */
export function validateVideoRefFile(file, { imagesOnly = false } = {}) {
  const name = file.name || 'File';
  const media = mediaOfFile(file);
  if (!media || (imagesOnly && media !== 'image')) {
    return imagesOnly
      ? `${name}: frames must be images (${MEDIA_RULES.image.names})`
      : `${name}: unsupported type (use an image, a video or an audio file)`;
  }
  const { names } = MEDIA_RULES[media];
  const max = media === 'video' ? maxVideoBytes() : MEDIA_RULES[media].max;
  if (file.size > max) return `${name}: ${media} files must be at most ${max / MB} MB (${names})`;
  return null;
}

/** Upload files one by one with `role`; returns the number uploaded. Problems are toasted. */
export async function uploadVideoRefFiles(taskId, files, role = 'ref') {
  let uploaded = 0;
  for (const file of files) {
    const problem = validateVideoRefFile(file, { imagesOnly: role !== 'ref' });
    if (problem) { showToast(problem, 'error'); continue; }
    try {
      const ref = await postRef(taskId, file, file.name || `pasted-${Date.now()}.png`, role);
      uploaded += 1;
      if (ref?.resized) showToast(describeResize(file.name || 'Image', ref.resized), 'info', 8000);
    } catch (err) {
      reportError(err, `Upload failed for ${file.name || 'file'}`);
    }
  }
  return uploaded;
}
