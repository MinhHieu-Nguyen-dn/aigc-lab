/**
 * Client-side History ZIP for deployments whose server cannot spare the CPU to zip
 * (Workers Free: 10 ms). The browser fetches each filtered image from its /files/ URL and
 * builds a store-only ZIP — same layout as the Bun server ZIP:
 * <project>/<task>/<runId>_<model>-<n>.<ext>. Missing/expired files are skipped.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A name safe as one path segment on every OS (mirrors the server's segment()). */
function segment(name) {
  const cleaned = String(name ?? '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim().replace(/^\.+/, '').slice(0, 80).trim();
  return cleaned || 'untitled';
}

const extOf = (url) => (/\.[a-z0-9]+$/i.exec(url.split('?')[0]) || [''])[0] || '.png';

function entryName(item, used) {
  const dir = `${segment(item.projectName)}/${segment(item.taskName)}`;
  const base = `${item.runId}_${segment(item.modelKey)}-${item.imageIndex + 1}`;
  const ext = extOf(item.image.url);
  let name = `${dir}/${base}${ext}`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${dir}/${base}-${n}${ext}`;
  used.add(name.toLowerCase());
  return name;
}

function dosDateTime(date) {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function localHeader(name, crc, size, stamp) {
  const buf = new Uint8Array(30 + name.length);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);       // version needed
  view.setUint16(6, 0x0800, true);   // UTF-8 names
  view.setUint16(8, 0, true);        // method: stored
  view.setUint16(10, stamp.time, true);
  view.setUint16(12, stamp.day, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, name.length, true);
  buf.set(name, 30);
  return buf;
}

function centralDirectory(records, stamp, offset) {
  const size = records.reduce((n, r) => n + 46 + r.name.length, 0);
  const buf = new Uint8Array(size + 22);
  const view = new DataView(buf.buffer);
  let pos = 0;
  for (const rec of records) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, stamp.time, true);
    view.setUint16(pos + 14, stamp.day, true);
    view.setUint32(pos + 16, rec.crc, true);
    view.setUint32(pos + 20, rec.size, true);
    view.setUint32(pos + 24, rec.size, true);
    view.setUint16(pos + 28, rec.name.length, true);
    view.setUint32(pos + 42, rec.offset, true);
    buf.set(rec.name, pos + 46);
    pos += 46 + rec.name.length;
  }
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 8, records.length, true);
  view.setUint16(pos + 10, records.length, true);
  view.setUint32(pos + 12, size, true);
  view.setUint32(pos + 16, offset, true);
  return buf;
}

/**
 * Fetches every image and assembles the archive. Returns a Blob, or null when no image
 * could be fetched. `fetchImpl` is injectable for tests; production uses the global fetch.
 */
export async function buildHistoryZipBlob(images, fetchImpl = fetch) {
  const encoder = new TextEncoder();
  const used = new Set();
  const records = [];
  const parts = [];
  let offset = 0;
  for (const item of images) {
    const url = item.image?.url;
    if (!url || !url.startsWith('/files/')) continue;
    let bytes;
    try {
      const res = await fetchImpl(url);
      if (!res.ok) continue; // expired or deleted: the rest still downloads
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch { continue; }
    const name = encoder.encode(entryName(item, used));
    const crc = crc32(bytes);
    const header = localHeader(name, crc, bytes.length, dosDateTime(new Date()));
    records.push({ name, crc, size: bytes.length, offset });
    parts.push(header, bytes);
    offset += header.length + bytes.length;
  }
  if (!records.length) return null;
  parts.push(centralDirectory(records, dosDateTime(new Date()), offset));
  return new Blob(parts, { type: 'application/zip' });
}

export function zipFileName(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `history-images-${stamp}.zip`;
}

/** Builds the archive and saves it via a temporary object URL. Throws when nothing downloaded. */
export async function downloadHistoryZip(images) {
  const blob = await buildHistoryZipBlob(images);
  if (!blob) throw new Error('No downloadable images match these filters (the files may have expired)');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = zipFileName();
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}
