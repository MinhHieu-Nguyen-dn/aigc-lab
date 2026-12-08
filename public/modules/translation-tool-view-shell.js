/**
 * Shared layout + wiring for the translation tools: header, not-configured banner, a two-column
 * workspace (compose panel | selected job result) and the job history grid. Languages load once,
 * jobs come from the jobs controller, and polling only re-renders the parts whose jobs changed
 * (so a playing video or a dragged compare slider is not reset). Returns a dispose function.
 */
import { h, button, emptyState, loadingState } from './dom-helpers.js';
import {
  renderNotConfiguredBanner, loadAidgeLanguages, languageLabeler, startElapsedTicker,
} from './aidge-shared-widgets.js';
import { createTranslationJobsController } from './translation-jobs-controller.js';
import { renderTranslationJobList } from './translation-job-list.js';

/** Cheap change detector for one job. */
const jobKey = (job) => (job ? `${job.id}:${job.status}:${job.updatedAt ?? ''}` : '');

/**
 * @param {HTMLElement} main
 * @param {{kind: 'image'|'video', title: string, subtitle: string, pollMs: number, pollMode: 'detail'|'list',
 *   emptyHint: string, createCompose: Function, renderResult: Function}} cfg
 */
export function mountTranslationToolView(main, cfg) {
  let disposed = false;
  let compose = null;
  let label = languageLabeler();
  let listKey = null;
  let resultKey = null;
  const ids = { history: `tl-${cfg.kind}-history-title` };

  const bannerHost = h('div', {});
  const languagesLoading = () => h('div', { class: 'panel' }, loadingState('Loading languages…'));
  const composeHost = h('div', { class: 'tl-compose-host' }, languagesLoading());
  const resultHost = h('div', { class: 'tl-result-host' });
  const listHost = h('div', {});

  const ctl = createTranslationJobsController({
    kind: cfg.kind, pollMs: cfg.pollMs, pollMode: cfg.pollMode, onChange: render,
  });

  const root = h('div', { class: 'tl-view' },
    h('header', { class: 'project-header tl-header' },
      h('div', { class: 'tl-header-text' }, h('h1', {}, cfg.title), h('p', { class: 'muted' }, cfg.subtitle))),
    bannerHost,
    h('div', { class: 'tl-workspace' }, composeHost, resultHost),
    h('section', { class: 'stack tl-history', 'aria-labelledby': ids.history },
      h('div', { class: 'row between' },
        h('h2', { id: ids.history, class: 'tl-panel-title' }, 'History'),
        button('Refresh', () => void ctl.load(), { variant: 'ghost', title: 'Reload the job list' })),
      listHost));
  main.append(root);

  function render() {
    if (disposed) return;
    const nextListKey = `${ctl.loading}:${ctl.loadError ? 1 : 0}:${ctl.selectedId}:${ctl.jobs.map(jobKey).join('|')}`;
    if (nextListKey !== listKey) {
      listKey = nextListKey;
      renderTranslationJobList(listHost, { ctl, kind: cfg.kind, label, emptyHint: cfg.emptyHint });
    }
    const selected = ctl.selected();
    const waiting = ctl.loading && !selected;
    const nextResultKey = waiting ? 'loading' : jobKey(selected);
    if (nextResultKey !== resultKey) {
      resultKey = nextResultKey;
      if (waiting) resultHost.replaceChildren(h('div', { class: 'panel tl-result' }, loadingState()));
      else cfg.renderResult(resultHost, selected, label);
    }
  }

  async function loadLanguages() {
    try {
      const all = await loadAidgeLanguages();
      if (disposed) return;
      const langs = all?.[cfg.kind] ?? {};
      label = languageLabeler(langs.source, langs.target);
      compose = cfg.createCompose({ languages: langs, onSubmitted: (job) => ctl.add(job) });
      composeHost.replaceChildren(compose.element);
      listKey = null; resultKey = null; // re-render with readable language names
      render();
    } catch (err) {
      if (disposed) return;
      composeHost.replaceChildren(h('div', { class: 'panel' }, emptyState('Could not load languages', err.message,
        button('Retry', () => { composeHost.replaceChildren(languagesLoading()); void loadLanguages(); }))));
    }
  }

  const stopTicker = startElapsedTicker(root);
  void renderNotConfiguredBanner(bannerHost);
  void loadLanguages();
  void ctl.load();

  return () => {
    disposed = true;
    ctl.dispose();
    stopTicker();
    compose?.dispose();
  };
}
