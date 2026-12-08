/** Native base64 path: correctness plus a 7 MB reference timing budget (no pure-JS loop). */
import { describe, expect, it } from "vitest";
import { bytesToBase64 } from "../src/lib/base64.ts";

describe("bytesToBase64", () => {
  it("matches btoa on small inputs, including offset views", () => {
    for (const text of ["", "a", "ab", "abc", "hello world", "\u00ff\u00fe binary"]) {
      const bytes = new TextEncoder().encode(text);
      expect(bytesToBase64(bytes)).toBe(btoa(String.fromCharCode(...bytes)));
    }
    const backing = new Uint8Array([9, 9, 104, 105, 9, 9]);
    expect(bytesToBase64(backing.subarray(2, 4))).toBe(btoa("hi"));
  });

  it("encodes a 7 MB reference far inside the Free CPU budget", () => {
    const bytes = new Uint8Array(7 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i & 0xff;
    const start = performance.now();
    const encoded = bytesToBase64(bytes);
    const elapsed = performance.now() - start;
    expect(encoded.length).toBe(Math.ceil(bytes.length / 3) * 4);
    // The old JS loop measured ~235 ms for 7 MB; native encoding is orders faster.
    // 100 ms leaves generous slack for slow CI while still failing any per-byte JS loop.
    expect(elapsed).toBeLessThan(100);
    expect(encoded.slice(0, 8)).toBe("AAECAwQF");
  });
});
