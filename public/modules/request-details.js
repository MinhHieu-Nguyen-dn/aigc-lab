/**
 * The API request behind a model result: method, URL, headers (API key hidden) and JSON body
 * (reference images abbreviated to a stand-in). One request produces every image of a result,
 * so each of its images shows the same request. Results stored before the full request was
 * recorded only have the body.
 */
import { h } from './dom-helpers.js';

/** `{request, complete}` for a result, or null when nothing was sent (skipped models). */
export function requestOf(result) {
  if (result?.request) return { request: result.request, complete: true };
  if (result?.payload) return { request: { body: result.payload }, complete: false };
  return null;
}

const NOTE = 'Recorded before the full request was kept: only the body is available.';

/** Collapsed-by-default "API request" block, or null when the result has no request. */
export function renderRequestDetails(result, open = false) {
  const found = requestOf(result);
  if (!found) return null;
  return h('details', { class: 'json-details request-details', open },
    h('summary', {}, 'API request'),
    found.complete ? null : h('p', { class: 'field-note' }, NOTE),
    h('pre', { class: 'json' }, JSON.stringify(found.request, null, 2)));
}

/**
 * Persistent collapsible request panel for the image viewer: `show(info)` swaps in the request
 * of the image on screen (hidden when it has none) and keeps the open/closed state while
 * stepping through images.
 */
export function requestPanel() {
  const body = h('pre', { class: 'json' });
  const note = h('p', { class: 'field-note' }, NOTE);
  const element = h('details', { class: 'json-details request-details', hidden: true },
    h('summary', {}, 'API request'), note, body);
  return {
    element,
    show(info) {
      element.hidden = !info;
      if (!info) return;
      note.hidden = info.complete;
      body.textContent = JSON.stringify(info.request, null, 2);
    },
    available: () => !element.hidden,
    toggle: () => { element.open = !element.open; },
  };
}
