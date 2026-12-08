/**
 * Image Translation tool (Aidge ImageTranslationPro): compose panel + before/after result of the
 * selected job, job history below. Running jobs are polled one by one every 2 s until done/error.
 */
import { mountTranslationToolView } from './translation-tool-view-shell.js';
import { createImageTranslationComposeForm } from './image-translation-compose-form.js';
import { renderImageTranslationResult } from './image-translation-result-panel.js';

export function mountImageTranslationView(main) {
  return mountTranslationToolView(main, {
    kind: 'image',
    title: 'Image Translation',
    subtitle: 'Translate the text inside product images while keeping the layout, powered by Aidge.',
    pollMs: 2000,
    pollMode: 'detail',
    emptyHint: 'Translated images are kept here with their original, detected text and API request.',
    createCompose: createImageTranslationComposeForm,
    renderResult: renderImageTranslationResult,
  });
}
