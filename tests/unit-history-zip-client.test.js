/** The browser History ZIP builder: layout, CRC integrity, expired-file skips, dedupe. */
import { expect, test } from "bun:test";
import { buildHistoryZipBlob, zipFileName } from "../public/modules/history-zip-client.js";

const item = (over = {}) => ({
  runId: "r1", taskName: "Cats", projectName: "Alpha", modelKey: "mA", imageIndex: 0,
  image: { url: "/files/projects/p/tasks/t/runs/r1/mA-1.png" },
  ...over,
});

const bytesOf = (blob) => blob.arrayBuffer().then((b) => new Uint8Array(b));

/** Minimal store-only ZIP reader: returns [{name, bytes}] from local headers. */
function unzip(zip) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const out = [];
  let pos = 0;
  while (view.getUint32(pos, true) === 0x04034b50) {
    const crc = view.getUint32(pos + 14, true);
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = new TextDecoder().decode(zip.slice(pos + 30, pos + 30 + nameLen));
    const bytes = zip.slice(pos + 30 + nameLen + extraLen, pos + 30 + nameLen + extraLen + size);
    out.push({ name, bytes, crc });
    pos += 30 + nameLen + extraLen + size;
  }
  return { entries: out, end: pos };
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

test("builds a valid store-only ZIP with the server's entry layout", async () => {
  const a = new Uint8Array([1, 2, 3, 4]);
  const b = new Uint8Array([5, 6, 7, 8, 9]);
  const fetchImpl = async (url) => ({
    ok: true,
    arrayBuffer: async () => (url.endsWith("mA-1.png") ? a : b).buffer,
  });
  const blob = await buildHistoryZipBlob([item(), item({ imageIndex: 1, image: { url: "/files/projects/p/tasks/t/runs/r1/mA-2.png" } })], fetchImpl);
  expect(blob.type).toBe("application/zip");
  const zip = await bytesOf(blob);
  const { entries, end } = unzip(zip);
  expect(entries.map((e) => e.name)).toEqual(["Alpha/Cats/r1_mA-1.png", "Alpha/Cats/r1_mA-2.png"]);
  expect([...entries[0].bytes]).toEqual([...a]);
  expect(entries[0].crc).toBe(crc32(a));
  expect(entries[1].crc).toBe(crc32(b));
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  expect(view.getUint32(end, true)).toBe(0x02014b50); // central directory follows the entries
  expect(view.getUint32(zip.length - 22, true)).toBe(0x06054b50);
  expect(view.getUint16(zip.length - 22 + 10, true)).toBe(2);
});

test("skips expired files and non-/files URLs; null when nothing is downloadable", async () => {
  const okFetch = async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([9]).buffer });
  const goneFetch = async () => ({ ok: false });
  expect(await buildHistoryZipBlob([item()], goneFetch)).toBeNull();
  expect(await buildHistoryZipBlob([item({ image: { url: "https://elsewhere/x.png" } })], okFetch)).toBeNull();
  const blob = await buildHistoryZipBlob(
    [item(), item({ runId: "r2", image: { url: "/files/projects/p/tasks/t/runs/r2/mA-1.png" } })],
    async (url) => (url.includes("/r2/") ? { ok: false } : okFetch()));
  const { entries } = unzip(await bytesOf(blob));
  expect(entries.length).toBe(1);
});

test("dedupes colliding entry names and sanitizes path segments", async () => {
  const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer });
  const twin = item({ projectName: "Alpha", taskName: "Cats" });
  const blob = await buildHistoryZipBlob([twin, twin, item({ taskName: "../evil" })], fetchImpl);
  const { entries } = unzip(await bytesOf(blob));
  expect(entries.map((e) => e.name)).toEqual(["Alpha/Cats/r1_mA-1.png", "Alpha/Cats/r1_mA-1-2.png", "Alpha/_evil/r1_mA-1.png"]);
});

test("zip file name matches the server's pattern", () => {
  expect(zipFileName(new Date(2026, 11, 8, 9, 5, 3))).toBe("history-images-20261208-090503.zip");
});
