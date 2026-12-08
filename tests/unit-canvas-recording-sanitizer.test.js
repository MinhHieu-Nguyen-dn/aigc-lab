/**
 * Unit tests for the canvas recording sanitizer (public/canvas/recording-sanitizer.js). A replayed
 * run.json is untrusted: every field that reaches the DOM must be normalized to the live shape —
 * data: image photos only, hex palette, numeric ids/durations, allowlisted refs/joins/status, and
 * run-relative media paths. The file is a classic script that exposes globalThis.wcSanitizeRecording.
 */
import { describe, expect, test } from 'bun:test';
import '../public/canvas/recording-sanitizer.js';

const sanitize = globalThis.wcSanitizeRecording;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
const RUN = 'run-20261207-120000';

describe('recording sanitizer', () => {
  test('exposes a function and rejects non-objects', () => {
    expect(typeof sanitize).toBe('function');
    for (const bad of [null, undefined, 42, 'x', [], true]) expect(sanitize(bad)).toBeNull();
  });

  test('keeps only data:image photos, dropping script-bearing and non-image URLs', () => {
    const rec = { brief: { images: [
      { dataUrl: PNG },
      { dataUrl: '" onerror="fetch(1)' },
      { dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
      { dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' },
      { dataUrl: 'javascript:alert(1)' },
    ] } };
    const out = sanitize(rec);
    expect(out.brief.images).toHaveLength(1);
    expect(out.brief.images[0].dataUrl).toBe(PNG);
  });

  test('filters the palette to hex colors and restricts the ratio', () => {
    const out = sanitize({ concept: { data: { palette: ['#fff', '#A1B2C3', 'red;background-image:url(https://evil)', 'javascript:x', 42] } }, brief: { ratio: '9:16;background:url(x)' } });
    expect(out.concept.data.palette).toEqual(['#fff', '#A1B2C3']);
    expect(out.brief.ratio).toBe('9:16');
  });

  test('renumbers shot ids, coerces durations, and filters refs to the asset allowlist', () => {
    const out = sanitize({
      assets: { items: [{ id: 'A1' }, { id: 'A2' }] },
      story: { data: { shots: [
        { id: '<img src=x onerror=alert(1)>', title: 'One', duration: '6', refs: ['A1', 'A9', '<b>x</b>'] },
        { id: 99, duration: 'not-a-number', refs: 'A1' },
      ] } },
    });
    const shots = out.story.data.shots;
    expect(shots.map((s) => s.id)).toEqual([1, 2]);
    expect(shots[0].duration).toBe(6);
    expect(shots[1].duration).toBe(6); // fallback for a non-numeric duration
    expect(shots[0].refs).toEqual(['A1']);
    expect(shots[1].refs).toEqual([]); // a non-array refs value is dropped
  });

  test('allowlists joins, node status and call methods', () => {
    const out = sanitize({
      final: { joins: ['fade', 'evil', 'cut'], status: 'done"><script>' },
      calls: { concept: [{ id: 'ok', method: 'DELETE', path: '/x', at: 5, status: 200 }] },
    });
    expect(out.final.joins).toEqual(['fade', 'cut', 'cut']);
    expect(out.final.status).toBe('idle'); // unknown status falls back
    expect(out.calls.concept[0].method).toBe('GET'); // unknown method falls back
    expect(out.calls.concept[0].id).toBe('ok');
  });

  test('keeps run-relative media paths and https URLs, drops traversal and script URLs', () => {
    const out = sanitize({
      runId: RUN,
      video: { take: { local: `/output/${RUN}/take.mp4`, remoteUrl: 'https://x.oss-cn-beijing.aliyuncs.com/t.mp4', url: 'javascript:alert(1)' } },
      final: { result: { path: `/output/${RUN}/ad.mp4`, file: 'ad.mp4', width: 1080, height: 1920, duration: 30, bytes: 1000 } },
    });
    expect(out.video.take.local).toBe(`/output/${RUN}/take.mp4`);
    expect(out.video.take.remoteUrl).toBe('https://x.oss-cn-beijing.aliyuncs.com/t.mp4');
    expect(out.video.take.url).toBeNull();
    expect(out.final.result.path).toBe(`/output/${RUN}/ad.mp4`);

    const bad = sanitize({ runId: RUN, video: { take: { local: '/output/../../credentials.json' } }, final: { result: { path: 'javascript:alert(1)' } } });
    expect(bad.video.take.local).toBeNull();
    expect(bad.final.result).toBeNull();
  });

  test('caps call-log req/res payloads, shortens data: URLs, and stays idempotent', () => {
    const dataUrl = 'data:image/png;base64,' + 'A'.repeat(5000);
    const out = sanitize({ calls: { concept: [
      { id: 'a', req: { image: dataUrl, prompt: 'hi' }, res: { ok: true, n: 3 } },
      { id: 'b', req: 'x'.repeat(50000), res: { blob: 'y'.repeat(50000) } },
      { id: 'c' },
    ] } });
    const [a, b, c] = out.calls.concept;
    // small payloads keep their shape; long data: URLs are shortened like live logging does
    expect(a.req.image.length).toBeLessThan(200);
    expect(a.req.image.startsWith('data:image/png;base64,')).toBe(true);
    expect(a.req.prompt).toBe('hi');
    expect(a.res).toEqual({ ok: true, n: 3 });
    // oversized payloads become truncated preview strings within the cap
    for (const payload of [b.req, b.res]) {
      expect(typeof payload).toBe('string');
      expect(payload.length).toBeLessThanOrEqual(20000);
      expect(payload.endsWith('[payload truncated]')).toBe(true);
    }
    expect(c.req).toBeNull();
    expect(c.res).toBeNull();
    expect(sanitize(out)).toEqual(out);
  });

  test('validates the run id and is idempotent', () => {
    expect(sanitize({ runId: 'run-20261207-120000' }).runId).toBe(RUN);
    expect(sanitize({ runId: '../../etc' }).runId).toBe('');
    const rec = {
      runId: RUN, brief: { images: [{ dataUrl: PNG }], product: 'Ball', ratio: '16:9', shots: 4, shotDur: 6 },
      concept: { status: 'done', data: { title: 'T', palette: ['#123456'], assets: [{ id: 'A1', kind: 'product', name: 'Hero' }] } },
      assets: { items: [{ id: 'A1', kind: 'product', status: 'done', local: `/output/${RUN}/a.png` }] },
      story: { data: { shots: [{ id: 1, duration: 6, refs: ['A1'], prompt: 'p' }] } },
      final: { status: 'done', joins: ['cut'], clips: [{ label: 'Take', file: 'take.mp4', dur: 6 }], result: { path: `/output/${RUN}/ad.mp4`, file: 'ad.mp4', width: 1080, height: 1920, duration: 6, bytes: 10 } },
    };
    const once = sanitize(rec);
    expect(sanitize(once)).toEqual(once);
  });
});
