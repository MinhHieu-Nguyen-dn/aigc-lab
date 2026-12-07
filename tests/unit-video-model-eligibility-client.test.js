/**
 * Unit tests for the browser-side video helpers (plain JS modules from public/): model eligibility
 * must agree with the server's aspect-ratio rule, and blind mode must not leak the model via errors.
 * Written in JS because the public modules have no type declarations.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_VIDEO_CATALOG } from '../src/server/video-catalog-defaults.ts';
import { usesAspectRatio as serverUsesAspectRatio } from '../src/server/video-payload-families.ts';
import { DEFAULT_VIDEO_PARAMS, usesAspectRatio, videoModelProblems } from '../public/modules/video-model-eligibility.js';
import { blindSafeError } from '../public/modules/compare-blind-mode.js';

const model = (key) => DEFAULT_VIDEO_CATALOG.models.find((m) => m.key === key);
const frame = { id: 'r1', role: 'first_frame', media: 'image' };

describe('video model eligibility (client)', () => {
  test('usesAspectRatio mirrors the server rule for every catalog model and mode', () => {
    for (const m of DEFAULT_VIDEO_CATALOG.models) {
      for (const mode of ['t2v', 'i2v', 'kf2v', 'r2v']) expect(usesAspectRatio(m, mode)).toBe(serverUsesAspectRatio(m, mode));
    }
  });

  test('non-Wan i2v models ignore the aspect ratio, so PixVerse and Vidu can run together', () => {
    for (const aspectRatio of ['16:9', 'adaptive']) {
      const inputs = { mode: 'i2v', params: { ...DEFAULT_VIDEO_PARAMS, aspectRatio }, refs: [frame] };
      expect(videoModelProblems(model('pixverse-v6'), inputs)).toEqual([]);
      expect(videoModelProblems(model('vidu-q2-pro-fast'), inputs)).toEqual([]);
    }
  });

  test('the aspect ratio still matters for t2v / r2v and for Wan frame modes', () => {
    const wanOnly = { ...model('wan3.0-video'), aspectRatios: ['16:9'] };
    const params = { ...DEFAULT_VIDEO_PARAMS, aspectRatio: 'adaptive' };
    expect(videoModelProblems(model('pixverse-v6'), { mode: 't2v', params, refs: [] })).toContain('Aspect ratio adaptive not supported');
    expect(videoModelProblems(wanOnly, { mode: 'i2v', params, refs: [frame] })).toContain('Aspect ratio adaptive not supported');
  });
});

describe('blind-safe error text', () => {
  const skipped = { status: 'skipped', error: 'PixVerse V6 does not support Reference to video; not sent to the API.' };
  const failed = { status: 'error', error: 'Model.NotFound: pixverse/pixverse-v6-t2v' };

  test('shows the real error when not blind', () => {
    expect(blindSafeError(skipped, null)).toBe(skipped.error);
    expect(blindSafeError({ status: 'ok' }, null)).toBeNull();
  });

  test('hides labels and provider hints under an alias', () => {
    for (const result of [skipped, failed]) {
      const text = blindSafeError(result, 'Model A');
      expect(text).not.toContain('PixVerse');
      expect(text?.toLowerCase()).not.toContain('pixverse');
    }
    expect(blindSafeError({ status: 'ok' }, 'Model A')).toBeNull();
  });
});
