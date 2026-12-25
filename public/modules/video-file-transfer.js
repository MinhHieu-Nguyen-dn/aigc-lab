/** Video files in and out of browser memory, for the steps that rewrite a video locally. */

/** Downloads a stored video. `what` starts the error message, e.g. "The source video". */
export async function fetchVideoBytes(url, what) {
  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new Error(`${what} could not be downloaded (${err?.message ?? 'network error'}).`);
  }
  if (res.status === 404 || res.status === 410) throw new Error(`${what} is no longer stored.`);
  if (!res.ok) throw new Error(`${what} could not be downloaded (HTTP ${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Raw upload body. The server names the file by its content, so the type is only a hint. */
export const videoBlob = (bytes) => new Blob([bytes], { type: 'video/mp4' });
