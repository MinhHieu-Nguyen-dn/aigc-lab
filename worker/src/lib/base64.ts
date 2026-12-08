/**
 * Base64 for reference-image data URIs. nodejs_compat's Buffer is a native workerd binding,
 * so encoding runs in C++ — a 7 MB reference costs well under a millisecond of JS instead of
 * the ~235 ms a String.fromCharCode/btoa loop would burn against the Free 10 ms CPU budget.
 */
import { Buffer } from "node:buffer";

export function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}
