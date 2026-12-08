/** Registry definition for video generation models (GET / PUT /api/video-catalog). */
import { state } from './app-state.js';
import { ensureVideoCatalog, saveVideoCatalog } from './video-catalog-store.js';
import { identityFields, usd } from './model-registry-common-fields.js';
import { videoModelFields, VIDEO_MODE_LABELS } from './model-registry-video-fields.js';

/** One line per distinct API model id, naming the modes that use it. */
function modeIds(modes) {
  const byId = new Map();
  for (const [mode, id] of Object.entries(modes ?? {})) byId.set(id, [...(byId.get(id) ?? []), mode]);
  return [...byId].map(([id, list]) => [list.map((m) => VIDEO_MODE_LABELS[m] ?? m).join(', '), id]);
}

function priceRange(table) {
  const prices = Object.values(table ?? {});
  if (!prices.length) return 'No price set';
  const [low, high] = [Math.min(...prices), Math.max(...prices)];
  return `${low === high ? usd(low) : `${usd(low)} to ${usd(high)}`} per second`;
}

export const videoModelType = {
  id: 'video',
  label: 'Video generation',
  noun: 'video model',
  intro: 'Models offered in video tasks; new tasks start with the default one. They use the Model Studio credentials.',
  load: async () => (await ensureVideoCatalog({ force: true })).models,
  save: async (models) => { await saveVideoCatalog(models); return state.videoCatalog.models; },
  blank: () => ({
    key: '', label: '', provider: 'model-studio', family: 'wan', modes: {}, pricePerSecond: {},
    resolutions: ['720P', '1080P'], durations: { min: 2, max: 10 }, aspectRatios: ['16:9', '9:16', '1:1'],
    maxRefs: { image: 10, video: 0, audio: 0 }, supportsAudio: false, supportsNegativePrompt: false,
  }),
  describe: (m) => ({
    ids: modeIds(m.modes),
    chips: [
      m.resolutions.join(' / '),
      `${m.durations.min} to ${m.durations.max} s`,
      ...(m.supportsAudio ? ['Audio'] : []),
      ...(m.unreleased ? ['Unreleased'] : []),
    ],
    price: priceRange(m.pricePerSecond),
  }),
  removeBlocked: (_model, models) => (models.length > 1 ? null : 'Keep at least one video model'),
  fields: [...identityFields, ...videoModelFields],
};
