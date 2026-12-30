/**
 * What an image file says about itself, read from its bytes (pure, no decoding): the real format
 * and whether the file carries an alpha channel. The file name and MIME type are not trusted.
 */

const ascii = (b, start, length) => String.fromCharCode(...b.subarray(start, start + length));
const uint32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;

/** Alpha colour type (4 grey+alpha, 6 RGBA) or a tRNS chunk, which always precedes the pixel data. */
function pngHasAlpha(b) {
  if (b[25] === 4 || b[25] === 6) return true;
  for (let i = 8; i + 8 <= b.length;) {
    const type = ascii(b, i + 4, 4);
    if (type === 'tRNS') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    i += 12 + uint32(b, i);
  }
  return false;
}

function webpHasAlpha(b) {
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8X') return (b[20] & 0x10) !== 0;
  if (chunk === 'VP8L') return (b[24] & 0x10) !== 0;
  return false; // plain lossy VP8 cannot carry alpha
}

/** Transparent-colour flag in a graphic control extension before the first frame. */
function gifHasAlpha(b) {
  let i = 13 + (b[10] & 0x80 ? 3 * 2 ** ((b[10] & 7) + 1) : 0);
  while (i + 3 < b.length && b[i] === 0x21) {
    if (b[i + 1] === 0xf9) return (b[i + 3] & 1) === 1;
    i += 2;
    while (i < b.length && b[i] !== 0) i += b[i] + 1;
    i += 1;
  }
  return false;
}

/** AVIF / HEIF store alpha as an auxiliary image, named by a URN in the metadata at the start. */
function heifHasAlpha(b) {
  const head = new TextDecoder('latin1').decode(b.subarray(0, 65536));
  return head.includes('auxiliary:alpha') || head.includes('hevc:2015:auxid:1');
}

/**
 * @param {Uint8Array} b file bytes
 * @returns {{format: string, hasAlphaChannel: boolean|null}} `null` when the format does not say
 */
export function readImageFileInfo(b) {
  if (b.length >= 26 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') return { format: 'PNG', hasAlphaChannel: pngHasAlpha(b) };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8) return { format: 'JPEG', hasAlphaChannel: false };
  if (b.length >= 25 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return { format: 'WebP', hasAlphaChannel: webpHasAlpha(b) };
  if (b.length >= 13 && ascii(b, 0, 3) === 'GIF') return { format: 'GIF', hasAlphaChannel: gifHasAlpha(b) };
  if (b.length >= 12 && ascii(b, 4, 4) === 'ftyp') {
    const brand = ascii(b, 8, 4);
    return { format: brand.startsWith('avi') ? 'AVIF' : 'HEIF', hasAlphaChannel: heifHasAlpha(b) };
  }
  if (b.length >= 2 && ascii(b, 0, 2) === 'BM') return { format: 'BMP', hasAlphaChannel: null };
  return { format: 'Không rõ', hasAlphaChannel: null };
}
