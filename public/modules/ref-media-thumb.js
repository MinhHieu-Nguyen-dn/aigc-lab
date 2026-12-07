/**
 * Thumbnail for a reference of any media type: <img> for images, a muted metadata-only <video>
 * (its first frame acts as the poster) for videos, and a note icon for audio.
 */
import { h } from './dom-helpers.js';

/** `ref` needs `url`; `media` defaults to image. Extra props (class, alt, onClick…) apply to the element. */
export function renderRefThumb(ref, props = {}) {
  const media = ref?.media === 'video' || ref?.media === 'audio' ? ref.media : 'image';
  if (media === 'video') {
    // "#t=0.1" asks the browser to decode a frame so the thumbnail is not blank.
    return h('video', {
      ...props, src: `${ref.url}#t=0.1`, muted: true, preload: 'metadata', playsinline: true,
      'aria-label': props.alt ?? 'Reference video', alt: null,
    });
  }
  if (media === 'audio') {
    return h('span', { ...props, class: `audio-thumb ${props.class ?? ''}`.trim(), role: 'img', 'aria-label': props.alt || 'Audio reference', alt: null }, '♪');
  }
  return h('img', { alt: '', ...props, src: ref.url });
}
