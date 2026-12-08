/**
 * Which Global settings tab is open. Kept apart from the view so other screens (e.g. the Aidge
 * "not configured" banner) can pick the tab before navigating, without importing the view.
 */
let current = 'models';

export const settingsTab = () => current;

export function selectSettingsTab(tab) {
  current = tab === 'credentials' ? 'credentials' : 'models';
}
