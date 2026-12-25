/**
 * Before a slowed edit runs: read the task's reference video, slow it down in this browser and
 * upload the copy the model will edit. The original reference stays untouched.
 */
import { api, enc } from './api-client.js';
import { promptRefs, refMedia } from './video-mode-detection.js';
import { activeSlowDown, normalizeVideoParams } from './video-model-eligibility.js';
import { fetchVideoBytes, videoBlob } from './video-file-transfer.js';
import { restoreSpeedMp4, slowDownMp4 } from './video-retime.js';
import { reencodeSlowed } from './video-slow-encode.js';
import { needsMoreFrames } from './video-slow-samples.js';

/**
 * Uploads the slowed copy when the task needs one (resolves at once otherwise). Throws an Error
 * with a readable message when the video cannot be slowed, so no run is started.
 * @param {object} task
 * @param {(text: string) => void} [onProgress]
 * @param {{reencode?: (bytes: Uint8Array, factor: number) => Promise<Uint8Array>}} [options]
 */
export async function uploadSlowedReference(task, onProgress = () => {}, { reencode = reencodeSlowed } = {}) {
  const factor = activeSlowDown(normalizeVideoParams(task.videoParams));
  if (task.kind !== 'video' || factor === 1) return;
  const videos = promptRefs(task.refs).filter((r) => refMedia(r) === 'video');
  if (videos.length !== 1) throw new Error('Slow-down needs exactly one reference video.');
  const [ref] = videos;
  if (!/\.(mp4|mov)$/i.test(ref.filename ?? '')) throw new Error('Slow-down works on MP4 and MOV reference videos only.');
  onProgress('Reading the reference video…');
  const source = await fetchVideoBytes(ref.url, 'The reference video');
  onProgress(`Slowing the reference video ${factor}×…`);
  // Models want at least 24 frames a second: when the frames alone are too few, some are repeated.
  const slowed = needsMoreFrames(source, factor) ? await reencode(source, factor) : slowDownMp4(source, factor);
  // Rehearse the restore now: a source it cannot handle (its sound, for one) must fail before the paid run.
  restoreSpeedMp4(slowed, source, factor);
  onProgress('Uploading the slowed video…');
  const query = new URLSearchParams({ refId: ref.id, factor: String(factor) });
  await api.post(`/api/tasks/${enc(task.id)}/slow-input?${query}`, videoBlob(slowed));
}
