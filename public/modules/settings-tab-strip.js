/** Accessible tab strip (click, arrows, Home, End) shared by the settings page and the model registry. */
import { h } from './dom-helpers.js';

/** `tabs` is [{id,label,count?}]. Returns the element; `onSelect` receives the chosen id. */
export function tabStrip({ label, tabs, selected, onSelect, idPrefix, panelId }) {
  // The caller may rebuild the strip on selection, so look the new button up again before focusing it.
  function choose(id, current) {
    const strip = current.parentElement;
    const host = strip.parentElement;
    onSelect(id);
    (host?.querySelector(`[data-tab="${id}"]`) ?? strip.querySelector(`[data-tab="${id}"]`))?.focus({ preventScroll: true });
  }
  const buttons = tabs.map((tab, i) => h('button', {
    type: 'button', role: 'tab', class: `tab${tab.id === selected ? ' active' : ''}`,
    'aria-selected': tab.id === selected ? 'true' : 'false', tabindex: tab.id === selected ? 0 : -1,
    id: `${idPrefix}-${tab.id}`, 'aria-controls': panelId,
    dataset: { tab: tab.id },
    onClick: (e) => choose(tab.id, e.currentTarget),
    onKeydown: (e) => {
      const target = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
      if (target === undefined) return;
      e.preventDefault();
      choose(tabs[target].id, e.currentTarget);
    },
  }, tab.label, tab.count === undefined ? null : h('span', { class: 'tab-count' }, String(tab.count))));
  const strip = h('div', { class: 'task-tabs', role: 'tablist', 'aria-label': label }, buttons);
  // A rebuilt strip starts scrolled to the left, which can hide the selected tab on narrow screens.
  // Only the strip scrolls here; scrollIntoView() would also move the page.
  queueMicrotask(() => {
    const active = strip.querySelector('[aria-selected="true"]');
    if (!active) return;
    const hidden = active.getBoundingClientRect().right - strip.getBoundingClientRect().right;
    if (hidden > 0) strip.scrollLeft += hidden;
  });
  return strip;
}
