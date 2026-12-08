/** Accessible tab strip (click and arrow keys) shared by the settings page and the model registry. */
import { h } from './dom-helpers.js';

/** `tabs` is [{id,label,count?}]. Returns the element; `onSelect` receives the chosen id. */
export function tabStrip({ label, tabs, selected, onSelect }) {
  const buttons = tabs.map((tab, i) => h('button', {
    type: 'button', role: 'tab', class: `tab${tab.id === selected ? ' active' : ''}`,
    'aria-selected': tab.id === selected ? 'true' : 'false', tabindex: tab.id === selected ? 0 : -1,
    dataset: { tab: tab.id },
    onClick: () => onSelect(tab.id),
    onKeydown: (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const next = tabs[(i + step + tabs.length) % tabs.length].id;
      const strip = e.currentTarget.parentElement;
      const host = strip.parentElement;
      onSelect(next);
      // The caller may rebuild the strip, so look the new button up again before focusing it.
      (host?.querySelector(`[data-tab="${next}"]`) ?? strip.querySelector(`[data-tab="${next}"]`))?.focus();
    },
  }, tab.label, tab.count === undefined ? null : h('span', { class: 'tab-count' }, String(tab.count))));
  return h('div', { class: 'task-tabs', role: 'tablist', 'aria-label': label }, buttons);
}
