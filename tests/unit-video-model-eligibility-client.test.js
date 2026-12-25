/**
 * Unit tests for the browser-side video helpers (plain JS modules from public/): model eligibility
 * must agree with the server's aspect-ratio rule, and blind mode must not leak the model via errors.
 * Written in JS because the public modules have no type declarations.
 */
import { describe, expect, test } from 'bun:test';
import { DEFAULT_VIDEO_CATALOG } from '../src/server/video-catalog-defaults.ts';
import { usesAspectRatio as serverUsesAspectRatio } from '../src/server/video-payload-families.ts';
import { SLOW_DOWN_FACTORS as SERVER_FACTORS } from '../src/server/video-slow-down.ts';
import { DEFAULT_VIDEO_PARAMS, SLOW_DOWN_FACTORS, estimateVideoCost, normalizeVideoParams, usesAspectRatio, videoModelProblems } from '../public/modules/video-model-eligibility.js';
import { detectVideoMode } from '../public/modules/video-mode-detection.js';
import { detectVideoMode as serverDetectVideoMode } from '../src/server/video-mode-detection.ts';
import { hasLongFormStructure, longFormTemplate, needsLongForm } from '../public/modules/video-long-form-prompt.js';
import { blindSafeError } from '../public/modules/compare-blind-mode.js';

const model = (key) => DEFAULT_VIDEO_CATALOG.models.find((m) => m.key === key);
const frame = { id: 'r1', role: 'first_frame', media: 'image' };

describe('video model eligibility (client)', () => {
  test('usesAspectRatio mirrors the server rule for every catalog model and mode', () => {
    for (const m of DEFAULT_VIDEO_CATALOG.models) {
      for (const mode of ['t2v', 'i2v', 'kf2v', 'r2v', 'edit', 'extend']) expect(usesAspectRatio(m, mode)).toBe(serverUsesAspectRatio(m, mode));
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

describe('HappyWan options (client)', () => {
  const vid = { id: 'v', role: 'ref', media: 'video' };
  const img = { id: 'i', role: 'ref', media: 'image' };
  const last = { id: 'l', role: 'last_frame', media: 'image' };

  test('mode detection agrees with the server for each task type', () => {
    const cases = [[[], 'auto'], [[last], 'auto'], [[frame, last], 'auto'], [[img], 'auto'], [[vid, img], 'edit'],
      [[img], 'edit'], [[vid], 'extend'], [[vid, vid, vid], 'extend'], [[frame, img], 'auto']];
    for (const [refs, taskType] of cases) {
      let server;
      try { server = serverDetectVideoMode(refs, taskType); } catch { server = null; }
      expect(detectVideoMode(refs, taskType).mode).toBe(server);
    }
  });

  test('a last frame alone, smart duration and edit length are gated per model', () => {
    const params = { ...DEFAULT_VIDEO_PARAMS };
    expect(videoModelProblems(model('wan3.0-video'), { mode: 'i2v', params, refs: [last] })).toContain('Needs a first frame');
    expect(videoModelProblems(model('happywan'), { mode: 'i2v', params, refs: [last] })).toEqual([]);
    const smart = { ...params, duration: -1 };
    expect(videoModelProblems(model('wan3.0-video'), { mode: 't2v', params: smart, refs: [] })).toContain('No smart duration');
    expect(videoModelProblems(model('happywan'), { mode: 't2v', params: smart, refs: [] })).toEqual([]);
    expect(videoModelProblems(model('happywan'), { mode: 'edit', params: { ...params, duration: 99 }, refs: [vid] })).toEqual([]);
  });

  test('normalizeVideoParams keeps the new fields and drops bad values', () => {
    expect(normalizeVideoParams({ duration: -1, taskType: 'edit', returnLastFrame: true, outputFormat: 'mov' }))
      .toMatchObject({ duration: -1, taskType: 'edit', returnLastFrame: true, outputFormat: 'mov' });
    expect(normalizeVideoParams({ taskType: 'remix', outputFormat: 'webm' })).toMatchObject({ taskType: 'auto', outputFormat: 'mp4' });
  });

  test('cost: input video seconds are billed, an edit runs as long as its source, smart length is unknown', () => {
    const prime = model('happywan-prime');
    const params = { ...DEFAULT_VIDEO_PARAMS, resolution: '720P', duration: 5 };
    expect(estimateVideoCost(prime, params, { mode: 't2v' })).toBeCloseTo(0.7);
    expect(estimateVideoCost(prime, params, { mode: 'edit', refVideoSeconds: [10] })).toBeCloseTo(10 * 0.14 + 10 * 0.084);
    expect(estimateVideoCost(prime, params, { mode: 'r2v', refVideoSeconds: [4] })).toBeCloseTo(5 * 0.14 + 4 * 0.084);
    expect(estimateVideoCost(prime, params, { mode: 'edit', refVideoSeconds: null })).toBeNull();
    expect(estimateVideoCost(prime, { ...params, duration: -1 }, { mode: 't2v' })).toBeNull();
    expect(estimateVideoCost(prime, params, { mode: 'r2v', refVideoSeconds: [Number.NaN] })).toBeNull();
  });

  test('cost: unknown ref video lengths only matter when they are billed or set the length', () => {
    const unbilled = { ...model('happywan-prime'), inputPricePerSecond: undefined };
    const params = { ...DEFAULT_VIDEO_PARAMS, resolution: '720P', duration: 5 };
    expect(estimateVideoCost(unbilled, params, { mode: 'r2v', refVideoSeconds: null })).toBeCloseTo(0.7);
    expect(estimateVideoCost(unbilled, params, { mode: 'edit', refVideoSeconds: null })).toBeNull();
  });

  test('slow-down multiplies the billed seconds of an edit only', () => {
    const prime = model('happywan-prime');
    const edit = { ...DEFAULT_VIDEO_PARAMS, resolution: '720P', duration: 5, taskType: 'edit', slowDown: 1.5 };
    expect(estimateVideoCost(prime, edit, { mode: 'edit', refVideoSeconds: [10] })).toBeCloseTo(15 * 0.14 + 15 * 0.084);
    const auto = { ...edit, taskType: 'auto' };
    expect(estimateVideoCost(prime, auto, { mode: 'r2v', refVideoSeconds: [4] })).toBeCloseTo(5 * 0.14 + 4 * 0.084);
  });

  test('slow-down is off by default and accepts only the offered factors', () => {
    expect(normalizeVideoParams({}).slowDown).toBe(1);
    expect(normalizeVideoParams({ slowDown: 1.75 }).slowDown).toBe(1.75);
    for (const bad of [3, '1.5', null, 0]) expect(normalizeVideoParams({ slowDown: bad }).slowDown).toBe(1);
    expect([1, ...SLOW_DOWN_FACTORS]).toEqual([...SERVER_FACTORS]);
  });

  test('long-form hint: over 20 s or smart length, unless the prompt has timed segments', () => {
    expect(needsLongForm({ duration: 20 }, 't2v')).toBe(false);
    expect(needsLongForm({ duration: 21 }, 't2v')).toBe(true);
    expect(needsLongForm({ duration: -1 }, 'r2v')).toBe(true);
    expect(needsLongForm({ duration: -1 }, 'edit')).toBe(false);
    const template = longFormTemplate(30);
    expect(template).toContain('[Global setup]');
    expect(template).toContain('Prohibitions:');
    expect(hasLongFormStructure(template)).toBe(true);
    expect(template.match(/\[\d\d:\d\d–\d\d:\d\d\]/g)).toHaveLength(4);
    expect(template).toContain('[00:23–00:30]');
    expect(hasLongFormStructure('a cat walks')).toBe(false);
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
