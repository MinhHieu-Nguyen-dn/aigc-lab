/**
 * Slow-down with repeated frames, for sources whose frames alone would give a too low frame rate
 * once slowed: decode in the browser (WebCodecs), show each frame longer by encoding it as often as
 * needed, and encode H.264 again. The picture only is re-encoded; the final video's sound still
 * comes from the untouched source.
 */
import { MAX_FPS, MIN_FPS, readVideoSamples, sourceFps, writeEncodedVideo } from './video-slow-samples.js';

/** Frames allowed to wait inside a codec before more are fed to it. */
const QUEUE_LIMIT = 8;

/** The `dequeue` event, unlike timers, is not throttled in a background tab. */
async function drain(codec, queueSize) {
  while (codec.state === 'configured' && queueSize() > QUEUE_LIMIT) {
    await new Promise((resolve) => codec.addEventListener('dequeue', resolve, { once: true }));
  }
}

function h264Codec(width, height, fps) {
  if (width * height > 1920 * 1088) return 'avc1.640034';
  return fps > 30 ? 'avc1.64002a' : 'avc1.640028';
}

export async function reencodeSlowed(bytes, factor) {
  if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') {
    throw new Error('This browser cannot slow this video. Use a current Chrome or Edge.');
  }
  const { samples, content, config } = readVideoSamples(bytes);
  const rate = sourceFps(bytes);
  const fps = Math.min(MAX_FPS, Math.max(MIN_FPS, rate));
  const total = Math.max(1, Math.round(content * factor * fps));
  const sourceBitrate = (samples.reduce((sum, s) => sum + s.data.length, 0) * 8) / content;
  const encoderConfig = {
    codec: h264Codec(config.codedWidth, config.codedHeight, fps),
    width: config.codedWidth,
    height: config.codedHeight,
    framerate: fps,
    bitrate: Math.round(Math.min(16e6, Math.max(3e6, (sourceBitrate / factor) * 1.25))),
    avc: { format: 'avc' },
  };
  if (!(await VideoEncoder.isConfigSupported(encoderConfig)).supported
    || !(await VideoDecoder.isConfigSupported(config)).supported) {
    throw new Error('This browser cannot process this video format. Convert it to an H.264 MP4 first.');
  }

  const chunks = [];
  let description = null;
  let failure = null;
  const fail = (err) => { failure ??= err; };
  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, key: chunk.type === 'key' });
      if (metadata?.decoderConfig?.description) description = new Uint8Array(metadata.decoderConfig.description).slice();
    },
    error: fail,
  });
  encoder.configure(encoderConfig);

  let held = null;
  let written = 0;
  const keyEvery = Math.round(fps * 2);
  /** Encodes `held` for every output frame shown before the source moment `until`. */
  const emitUntil = (until) => {
    for (; written < total && written / fps / factor < until - 1e-6; written++) {
      const frame = new VideoFrame(held, { timestamp: Math.round((written / fps) * 1e6), duration: Math.round(1e6 / fps) });
      encoder.encode(frame, { keyFrame: written % keyEvery === 0 });
      frame.close();
    }
  };
  const decoder = new VideoDecoder({
    // Frames arrive in the order they are shown.
    output: (frame) => {
      try {
        if (held) emitUntil(frame.timestamp / 1e6);
        held?.close();
        held = frame;
      } catch (err) {
        frame.close();
        fail(err);
      }
    },
    error: fail,
  });

  try {
    decoder.configure(config);
    for (const sample of samples) {
      if (failure) break;
      decoder.decode(new EncodedVideoChunk({ type: sample.key ? 'key' : 'delta', timestamp: Math.round(sample.time * 1e6), data: sample.data }));
      await drain(decoder, () => decoder.decodeQueueSize);
      await drain(encoder, () => encoder.encodeQueueSize);
    }
    if (!failure) await decoder.flush();
    if (!failure && held) emitUntil(Infinity);
    if (!failure) await encoder.flush();
  } catch (err) {
    fail(err);
  } finally {
    held?.close();
    if (decoder.state !== 'closed') decoder.close();
    if (encoder.state !== 'closed') encoder.close();
  }
  if (failure || !description || chunks.length !== total) {
    throw new Error(`The video could not be slowed in this browser (${failure?.message ?? 'incomplete result'}).`);
  }
  return writeEncodedVideo(bytes, { chunks, description, fps });
}
