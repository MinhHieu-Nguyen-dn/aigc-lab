/**
 * Video Translation tool (Aidge VideoTranslation): compose panel + original/translated players of
 * the selected job, job history below. The server polls Aidge; this view re-fetches the job list
 * every 5 s while any job is running.
 */
import { mountTranslationToolView } from './translation-tool-view-shell.js';
import { createVideoTranslationComposeForm } from './video-translation-compose-form.js';
import { renderVideoTranslationResult } from './video-translation-result-panel.js';

export function mountVideoTranslationView(main) {
  return mountTranslationToolView(main, {
    kind: 'video',
    title: 'Video Translation',
    subtitle: 'Dub speech and translate on-screen text in short videos, powered by Aidge.',
    pollMs: 5000,
    pollMode: 'list',
    emptyHint: 'Translated videos are kept here with their original, usage and API request.',
    createCompose: createVideoTranslationComposeForm,
    renderResult: renderVideoTranslationResult,
  });
}
