/** Reference video lengths for the cost estimate; `<video>` is faked because only its metadata events matter. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { DEFAULT_VIDEO_CATALOG } from '../src/server/video-catalog-defaults.ts';
import { refVideoSeconds } from '../public/modules/video-ref-durations.js';
import { DEFAULT_VIDEO_PARAMS, estimateVideoCost } from '../public/modules/video-model-eligibility.js';

const probes = [];
const original = globalThis.document;
beforeAll(() => {
  globalThis.document = {
    createElement: () => {
      const handlers = {};
      const video = {
        duration: NaN, removeAttribute() {}, load() {},
        addEventListener: (name, fn) => { handlers[name] = fn; },
        finish: (name, duration) => { video.duration = duration; handlers[name](); },
      };
      probes.push(video);
      return video;
    },
  };
});
afterAll(() => { if (original === undefined) delete globalThis.document; else globalThis.document = original; });

const prime = DEFAULT_VIDEO_CATALOG.models.find((m) => m.key === 'happywan-prime');
const refs = (url) => [{ id: 'v', role: 'ref', media: 'video', url }];
const cost = (url) => estimateVideoCost(prime, DEFAULT_VIDEO_PARAMS, { mode: 'r2v', refVideoSeconds: refVideoSeconds(refs(url)) });

test('a video still being measured has no estimate yet, then one once its length is known', () => {
  expect(refVideoSeconds(refs('/a.mp4'))).toBeNull();
  expect(cost('/a.mp4')).toBeNull();
  probes.at(-1).finish('loadedmetadata', 4);
  expect(refVideoSeconds(refs('/a.mp4'))).toEqual([4]);
  expect(cost('/a.mp4')).toBeGreaterThan(0);
});

test('an unreadable video has no estimate instead of breaking the model list', () => {
  refVideoSeconds(refs('/b.mp4'));
  probes.at(-1).finish('error', NaN);
  expect(refVideoSeconds(refs('/b.mp4'))).toEqual([NaN]);
  expect(cost('/b.mp4')).toBeNull();
});
