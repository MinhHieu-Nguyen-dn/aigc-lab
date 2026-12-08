/**
 * Global settings: a "Models" tab (the model registry) and a "Credentials" tab
 * (Model Studio and Aidge connections used by default).
 */
import { h, clear } from './dom-helpers.js';
import { createConnectionSettingsForm } from './connection-settings-form.js';
import { createAidgeConnectionSettingsForm } from './aidge-connection-settings-form.js';
import { createModelRegistryPanel } from './model-registry-panel.js';
import { selectSettingsTab, settingsTab } from './settings-tab-state.js';
import { tabStrip } from './settings-tab-strip.js';

const TABS = [{ id: 'models', label: 'Models' }, { id: 'credentials', label: 'Credentials' }];

function credentialPanels() {
  return [
    h('section', { class: 'panel stack' },
      h('h3', { class: 'section-title' }, 'Model Studio credentials (Global)'),
      h('p', { class: 'muted small' }, 'Used by every project without an override. Saving runs a no-cost probe request.'),
      createConnectionSettingsForm({ scope: 'global' })),
    h('section', { class: 'panel stack' },
      h('h3', { class: 'section-title' }, 'Aidge credentials (Image & Video Translation)'),
      h('p', { class: 'muted small' }, 'Used by the Image Translation and Video Translation tools. Saving runs a no-cost probe request.'),
      createAidgeConnectionSettingsForm()),
  ];
}

export function mountSettingsView(main) {
  const tabsHost = h('div', { class: 'settings-tabs' });
  const body = h('div', { class: 'stack settings-body', role: 'tabpanel', id: 'settings-panel' });

  function show(tab) {
    selectSettingsTab(tab);
    clear(tabsHost).append(tabStrip({
      label: 'Settings sections', tabs: TABS, selected: settingsTab(), onSelect: show, idPrefix: 'settings-tab', panelId: 'settings-panel',
    }));
    body.setAttribute('aria-labelledby', `settings-tab-${settingsTab()}`);
    clear(body).append(...(settingsTab() === 'credentials' ? credentialPanels() : [createModelRegistryPanel()]));
  }

  main.append(h('header', { class: 'project-header' }, h('h1', {}, 'Global settings')), tabsHost, body);
  show(settingsTab());
  return null;
}
