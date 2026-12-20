/** Video-specific form fields. Allowed values mirror the server validator (video-catalog-store.ts). */
import { keyedBy } from './model-registry-common-fields.js';

const RESOLUTIONS = ['360P', '480P', '540P', '720P', '1080P'];
const ASPECT_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
const MEDIA = [['image', 'Image'], ['video', 'Video'], ['audio', 'Audio']];

export const VIDEO_MODE_LABELS = {
  t2v: 'Text', i2v: 'First frame', kf2v: 'First + last frame', r2v: 'References', edit: 'Video edit', extend: 'Video extend',
};

export const videoModelFields = [
  {
    name: 'family', kind: 'select', label: 'Request format',
    options: [['wan', 'Wan'], ['pixverse', 'PixVerse'], ['vidu', 'Vidu']],
    hint: 'How requests are built. Only the Wan format can carry reference video and audio.',
  },
  {
    name: 'modes', kind: 'keyed', input: 'text', label: 'API model ID per mode', mono: true, maxlength: 128,
    keys: Object.entries(VIDEO_MODE_LABELS),
    hint: 'Fill only the modes the model supports (at least one).',
  },
  { name: 'resolutions', kind: 'choices', label: 'Resolutions', options: RESOLUTIONS },
  {
    name: 'pricePerSecond', kind: 'keyed', input: 'number', label: 'Price per output second (USD)', min: 0,
    keys: keyedBy(RESOLUTIONS),
  },
  {
    name: 'audioPricePerSecond', kind: 'keyed', input: 'number', label: 'Price per second with audio (USD)', min: 0,
    keys: keyedBy(RESOLUTIONS), omitWhenEmpty: true, hint: 'Leave empty if audio costs the same.',
  },
  {
    name: 'inputPricePerSecond', kind: 'keyed', input: 'number', label: 'Price per input video second (USD)', min: 0,
    keys: keyedBy(RESOLUTIONS), omitWhenEmpty: true, hint: 'Set when reference / source video seconds are billed too (HappyWan).',
  },
  {
    name: 'durations', kind: 'keyed', input: 'number', label: 'Duration (seconds)', min: 1, max: 45, step: 1, required: true,
    keys: [['min', 'Shortest'], ['max', 'Longest']],
  },
  { name: 'aspectRatios', kind: 'choices', label: 'Aspect ratios', options: ASPECT_RATIOS },
  {
    name: 'maxRefs', kind: 'keyed', input: 'number', label: 'Max references', min: 0, max: 50, step: 1, required: true,
    keys: MEDIA,
  },
  {
    name: 'refTemplates', kind: 'keyed', input: 'text', label: 'Reference templates', mono: true, maxlength: 200,
    keys: MEDIA, omitWhenEmpty: true, hint: 'Prompt text for an @ chip; {n} is its number within that media type.',
  },
  { name: 'supportsAudio', kind: 'checkbox', label: 'Can generate audio' },
  { name: 'supportsNegativePrompt', kind: 'checkbox', label: 'Supports negative prompt' },
  { name: 'supportsSeed', kind: 'checkbox', label: 'Accepts a seed', default: true },
  {
    name: 'supportsPromptExtend', kind: 'checkbox', label: 'Accepts prompt extend',
    default: (model) => (model.family ?? 'wan') === 'wan',
  },
  { name: 'supportsSmartDuration', kind: 'checkbox', label: 'Smart duration (-1: the model picks the length)' },
  { name: 'supportsLastFrame', kind: 'checkbox', label: 'Can return the last frame' },
  { name: 'supportsLastFrameOnly', kind: 'checkbox', label: 'Accepts a last frame without a first frame' },
  { name: 'supportsMov', kind: 'checkbox', label: 'Can output .mov' },
  {
    name: 'concurrencyGroup', kind: 'text', label: 'Queue group', mono: true, maxlength: 64,
    hint: 'Models in one group share a concurrency limit. Empty: the request format (wan, pixverse, vidu).',
  },
  {
    name: 'maxConcurrent', kind: 'number', label: 'Max concurrent tasks', min: 1, max: 50, step: 1,
    hint: 'For the queue group. Empty: the default of the request format.',
  },
  { name: 'unreleased', kind: 'checkbox', label: 'Mark as unreleased' },
  { name: 'note', kind: 'textarea', label: 'Note', maxlength: 500 },
];
