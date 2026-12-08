/**
 * Video model catalog (GET / PUT /api/video-catalog), loaded lazily the first time a video task,
 * the settings editor or a video re-run needs it. Emits 'video-catalog' after every change.
 */
import { state, emit } from './app-state.js';
import { api, asArray } from './api-client.js';

let inflight = null;

/** Load the catalog once (or again with `force`). Rejects with ApiError on failure. */
export function ensureVideoCatalog({ force = false } = {}) {
  if (state.videoCatalog.loaded && !force) return Promise.resolve(state.videoCatalog);
  if (inflight) return inflight;
  inflight = api.get('/api/video-catalog')
    .then((data) => {
      state.videoCatalog = { models: asArray(data, 'models'), loaded: true };
      emit('video-catalog');
      return state.videoCatalog;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/** Replace the catalog on the server and keep the saved copy (server-normalised when returned). */
export async function saveVideoCatalog(models) {
  const saved = await api.put('/api/video-catalog', { models });
  const next = asArray(saved, 'models');
  state.videoCatalog = { models: next.length ? next : models, loaded: true };
  emit('video-catalog');
  return state.videoCatalog;
}

export function videoCatalogModel(key) {
  return state.videoCatalog.models.find((m) => m.key === key) ?? null;
}
