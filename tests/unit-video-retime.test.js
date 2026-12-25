/**
 * Lossless MP4 / MOV retiming, checked with real ffmpeg / ffprobe on generated files: length, frame
 * count, untouched frames, source audio and full decode. Skipped where ffmpeg is not installed.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreSpeedMp4, slowDownMp4, videoSeconds } from '../public/modules/video-retime.js';
import { needsMoreFrames, readVideoSamples, sourceFps, writeEncodedVideo } from '../public/modules/video-slow-samples.js';

const hasFfmpeg = Boolean(Bun.which('ffmpeg') && Bun.which('ffprobe'));
const dir = mkdtempSync(join(tmpdir(), 'video-retime-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let files = 0;
function sh(cmd) {
  const res = Bun.spawnSync(cmd);
  const err = res.stderr.toString();
  if (res.exitCode !== 0) throw new Error(`${cmd.join(' ')}\n${err}`);
  return { out: res.stdout.toString(), err };
}

/** A test pattern with a tone, as bytes. `args` are output options. */
function clip({ seconds = 3, fps = 24, audio = true, ext = 'mp4', args = [] } = {}) {
  const path = join(dir, `in${files++}.${ext}`);
  sh(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=192x108:rate=${fps}:duration=${seconds}`,
    ...(audio ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`] : []),
    '-pix_fmt', 'yuv420p', ...args, path]);
  return new Uint8Array(readFileSync(path));
}

const save = (bytes, ext = 'mp4') => {
  const path = join(dir, `out${files++}.${ext}`);
  writeFileSync(path, bytes);
  return path;
};

/** Hash of the encoded packets of one stream (independent of timing). */
function packetHashes(path, stream) {
  return sh(['ffmpeg', '-v', 'error', '-i', path, '-map', `0:${stream}:0`, '-c', 'copy', '-f', 'framemd5', '-']).out
    .split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop().trim());
}

function probe(bytes, ext) {
  const path = save(bytes, ext);
  const { streams, format } = JSON.parse(sh(['ffprobe', '-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', path]).out);
  // A full decode must succeed without a single warning about the container or the frames.
  expect(sh(['ffmpeg', '-v', 'error', '-i', path, '-f', 'null', '-']).err).toBe('');
  const video = streams.find((s) => s.codec_type === 'video');
  return {
    path, streams: streams.map((s) => s.codec_type).sort(), duration: Number(format.duration),
    codec: video.codec_name, frames: Number(video.nb_read_frames), videoSeconds: Number(video.duration), startTime: Number(video.start_time),
  };
}

const LAYOUTS = {
  'B-frames, moov after mdat': { args: ['-c:v', 'libx264', '-bf', '3', '-g', '24'] },
  'B-frames, moov before mdat': { args: ['-c:v', 'libx264', '-bf', '3', '-movflags', '+faststart'] },
  'no B-frames, NTSC frame rate': { fps: '30000/1001', args: ['-c:v', 'libx264', '-bf', '0'] },
  'negative composition offsets': { args: ['-c:v', 'libx264', '-bf', '3', '-movflags', '+negative_cts_offsets'] },
  'MOV with PCM audio': { ext: 'mov', args: ['-c:v', 'libx264', '-bf', '2', '-c:a', 'pcm_s16le'] },
};

describe.skipIf(!hasFfmpeg)('video retiming', () => {
  for (const [name, options] of Object.entries(LAYOUTS)) {
    test(`slow down then restore: ${name}`, () => {
      const source = clip(options);
      const before = probe(source, options.ext);
      const frames = packetHashes(before.path, 'v');
      for (const factor of [1.25, 1.5, 1.75, 2]) {
        const slowed = probe(slowDownMp4(source, factor), options.ext);
        expect(slowed.streams).toEqual(['video']);
        expect(slowed.frames).toBe(before.frames);
        expect(Math.abs(slowed.videoSeconds - before.videoSeconds * factor)).toBeLessThan(0.002);
        expect(packetHashes(slowed.path, 'v')).toEqual(frames);
      }
      const final = probe(restoreSpeedMp4(slowDownMp4(source, 1.5), source, 1.5), options.ext);
      expect(final.streams).toEqual(['audio', 'video']);
      expect(final.frames).toBe(before.frames);
      expect(Math.abs(final.videoSeconds - before.videoSeconds)).toBeLessThan(0.002);
      expect(Math.abs(final.duration - before.duration)).toBeLessThan(0.03);
      expect(packetHashes(final.path, 'v')).toEqual(frames);
      expect(packetHashes(final.path, 'a')).toEqual(packetHashes(before.path, 'a'));
    });
  }

  test('an edit with another codec, frame rate, timescale and its own audio gets the source length and audio', () => {
    const source = clip({ args: ['-c:v', 'libx264', '-bf', '3'] });
    const original = probe(source);
    // 1 % longer than asked for, as models round to their own frame grid.
    const edits = [
      clip({ seconds: 4.54, fps: 25, args: ['-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', '-video_track_timescale', '90000'] }),
      clip({ seconds: 4.5, fps: 16, ext: 'mov', args: ['-c:v', 'mpeg4', '-video_track_timescale', '600'] }),
    ];
    for (const edited of edits) {
      const input = probe(edited);
      const final = probe(restoreSpeedMp4(edited, source, 1.5));
      expect(final).toMatchObject({ streams: ['audio', 'video'], codec: input.codec, frames: input.frames });
      expect(Math.abs(final.videoSeconds - original.videoSeconds)).toBeLessThan(0.002);
      expect(packetHashes(final.path, 'a')).toEqual(packetHashes(original.path, 'a'));
      expect(packetHashes(final.path, 'v')).toEqual(packetHashes(input.path, 'v'));
    }
  });

  test('PCM audio from a MOV source is playable inside an MP4 edit', () => {
    const source = clip({ ext: 'mov', args: ['-c:v', 'libx264', '-c:a', 'pcm_s16be'] });
    const final = probe(restoreSpeedMp4(clip({ seconds: 6, audio: false }), source, 2));
    expect(final.streams).toEqual(['audio', 'video']);
    expect(packetHashes(final.path, 'a').length).toBeGreaterThan(0);
  });

  test('a source without audio gives a final video without audio, even when the edit has some', () => {
    const source = clip({ audio: false });
    const final = probe(restoreSpeedMp4(clip({ seconds: 6 }), source, 2));
    expect(final.streams).toEqual(['video']);
    expect(Math.abs(final.duration - 3)).toBeLessThan(0.002);
  });

  test('an edit of an unexpected length keeps the nominal speed', () => {
    const final = probe(restoreSpeedMp4(clip({ seconds: 3, audio: false }), clip({ seconds: 3 }), 1.5));
    expect(Math.abs(final.videoSeconds - 2)).toBeLessThan(0.002);
  });

  test('a trimmed source (edit list) counts with its shown length; a delayed one keeps its delay', () => {
    const base = save(clip({ seconds: 4, args: ['-c:v', 'libx264', '-g', '48', '-bf', '2'] }));
    const trimmed = join(dir, 'trimmed.mp4');
    sh(['ffmpeg', '-v', 'error', '-y', '-ss', '1', '-i', base, '-c', 'copy', trimmed]);
    const bytes = new Uint8Array(readFileSync(trimmed));
    expect(Math.abs(videoSeconds(bytes) - 3)).toBeLessThan(0.1);
    expect(Math.abs(probe(slowDownMp4(bytes, 2)).videoSeconds - videoSeconds(bytes) * 2)).toBeLessThan(0.1);

    const delayed = join(dir, 'delayed.mp4');
    sh(['ffmpeg', '-v', 'error', '-y', '-itsoffset', '0.5', '-i', base, '-i', base, '-map', '0:v', '-map', '1:a', '-c', 'copy', delayed]);
    const source = new Uint8Array(readFileSync(delayed));
    const slowed = slowDownMp4(source, 2);
    expect(probe(slowed).startTime).toBeCloseTo(0, 2);
    const final = probe(restoreSpeedMp4(slowed, source, 2));
    expect(final.startTime).toBeCloseTo(0.5, 2);
    expect(Math.abs(final.duration - probe(source).duration)).toBeLessThan(0.03);
  });

  test('unsupported files are refused with a readable message', () => {
    const fragmented = clip({ args: ['-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov'] });
    expect(() => slowDownMp4(fragmented, 1.5)).toThrow('Source video: Fragmented MP4 files are not supported.');
    const good = clip();
    expect(() => slowDownMp4(good.slice(0, good.length - 500), 1.5)).toThrow(/damaged or incomplete/);
    expect(() => restoreSpeedMp4(fragmented, good, 1.5)).toThrow(/^Edited video: Fragmented/);
    expect(() => slowDownMp4(good, 0)).toThrow('Unsupported speed factor');
  });
});

test('files that are not MP4 / MOV are refused with a readable message', () => {
  for (const bytes of [new Uint8Array(0), new TextEncoder().encode('hello world, not a video'), new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5])]) {
    expect(() => slowDownMp4(bytes, 1.5)).toThrow('Source video: This file is not an MP4 or MOV video.');
  }
});

describe.skipIf(!hasFfmpeg)('slowing with repeated frames', () => {
  const h264 = (args = []) => ['-c:v', 'libx264', '-bf', '0', '-g', '12', ...args];

  test('only sources that would drop out of 24-60 frames a second need more frames', () => {
    const at30 = clip({ fps: 30, args: h264() });
    expect(sourceFps(at30)).toBeCloseTo(30, 2);
    expect(needsMoreFrames(at30, 1.25)).toBe(false);
    for (const factor of [1.5, 1.75, 2]) expect(needsMoreFrames(at30, factor)).toBe(true);
    expect(needsMoreFrames(clip({ fps: 24, args: h264() }), 1.25)).toBe(true);
    expect(needsMoreFrames(clip({ fps: 60, args: h264() }), 2)).toBe(false);
  });

  test('frames are read with their shown times, also with B-frames', () => {
    const { samples, content, config } = readVideoSamples(clip({ args: ['-c:v', 'libx264', '-bf', '3'] }));
    expect(config).toMatchObject({ codedWidth: 192, codedHeight: 108 });
    expect(config.codec).toMatch(/^avc1\.[0-9a-f]{6}$/);
    expect(content).toBeCloseTo(3, 2);
    const times = samples.map((s) => s.time).sort((a, b) => a - b);
    expect(times).toHaveLength(72);
    times.forEach((t, i) => expect(t).toBeCloseTo(i / 24, 3));
    expect(samples[0].key).toBe(true);
  });

  test('encoded frames are written as a playable video-only file that restores to the source', () => {
    const source = clip({ args: h264() });
    const { samples, config } = readVideoSamples(source);
    // The source's own frames stand in for an encoder's output.
    const bytes = writeEncodedVideo(source, { chunks: samples, description: config.description, fps: 16 });
    const written = probe(bytes);
    expect(written.streams).toEqual(['video']);
    expect(written.frames).toBe(samples.length);
    expect(written.videoSeconds).toBeCloseTo(4.5, 2); // 1.5× as long as the 3 s source
    expect(packetHashes(written.path, 'v')).toEqual(packetHashes(save(source), 'v'));
    expect(videoSeconds(restoreSpeedMp4(bytes, source, 1.5))).toBeCloseTo(3, 2);
  });
});
