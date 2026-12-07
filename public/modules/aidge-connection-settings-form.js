/**
 * Aidge connection form (Global settings): endpoint + API key used by Image and Video Translation.
 * The key is never displayed: only `apiKeyMasked` from the server is shown, and an empty key
 * field on save means "keep the stored key". "Save & test" PUTs and shows the probe result,
 * "Test" probes without saving, "Remove key" deletes the stored key (an env key still applies).
 */
import { h, clear, button } from './dom-helpers.js';
import { api } from './api-client.js';
import { reportError, showToast } from './toast-notifications.js';
import { confirmAction } from './modal-dialogs.js';
import { formatMs } from './format-helpers.js';
import { invalidateAidgeStatus } from './aidge-shared-widgets.js';

export const AIDGE_DEFAULT_ENDPOINT = 'https://aidge.ap-southeast-1.aliyuncs.com';

const KIND_LABELS = {
  ok: 'Connected — key accepted',
  invalid_key: 'Invalid API key',
  unreachable: 'Endpoint unreachable',
  not_opened: 'Service not activated for this account',
  unexpected: 'Unexpected response',
};

const SOURCE_BADGES = {
  stored: ['Stored', 'status-ok'],
  env: ['From AIDGE_API_KEY env', 'status-info'],
  none: ['Not set', 'status-error'],
};

/** Probe result: kind headline, HTTP status, latency, detected auth mode and message. */
function renderAidgeTestResult(result) {
  if (!result || typeof result !== 'object') return null;
  const kind = result.kind ?? (result.ok ? 'ok' : 'unexpected');
  const facts = [
    result.httpStatus ? `HTTP ${result.httpStatus}` : null,
    result.latencyMs !== undefined && result.latencyMs !== null ? formatMs(result.latencyMs) : null,
    result.authMode ? `auth: ${result.authMode}` : null,
  ].filter(Boolean).join(' · ');
  return h('div', { class: `test-result kind-${kind}`, role: 'status' },
    h('strong', {}, KIND_LABELS[kind] ?? kind),
    facts ? h('span', { class: 'muted' }, ` · ${facts}`) : null,
    result.message ? h('div', { class: 'small' }, result.message) : null);
}

export function createAidgeConnectionSettingsForm() {
  const endpoint = h('input', {
    type: 'text', autocomplete: 'off', spellcheck: false, placeholder: AIDGE_DEFAULT_ENDPOINT, id: 'aidge-endpoint',
  });
  const apiKey = h('input', {
    type: 'password', autocomplete: 'new-password', spellcheck: false, placeholder: 'Paste Aidge API key',
    id: 'aidge-api-key', 'aria-describedby': 'aidge-key-note',
  });
  const sourceBadge = h('span', { class: 'badge' }, 'Loading…');
  const keyNote = h('p', { class: 'field-note', id: 'aidge-key-note' });
  const authNote = h('p', { class: 'field-note', hidden: true });
  const resultHost = h('div', { class: 'test-result-host', 'aria-live': 'polite' });
  const saveBtn = button('Save & test', null, { variant: 'primary', type: 'submit' });
  const testBtn = button('Test', () => void test(), { title: 'Probe Aidge without saving (no cost)' });
  const removeBtn = button('Remove key', () => void removeKey(), { variant: 'ghost danger' });
  removeBtn.hidden = true;
  let current = null;

  const el = h('form', { class: 'creds-form stack', onSubmit: (e) => { e.preventDefault(); void save(); } },
    h('div', { class: 'row' }, h('span', { class: 'field-label' }, 'Key source'), sourceBadge),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Endpoint'), endpoint,
      h('span', { class: 'field-note' }, `Leave empty for the default (${AIDGE_DEFAULT_ENDPOINT}).`)),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'API key'), apiKey, keyNote),
    authNote,
    h('div', { class: 'row' }, saveBtn, testBtn, removeBtn),
    resultHost);

  function setBusy(busy, text) {
    saveBtn.disabled = busy;
    testBtn.disabled = busy;
    removeBtn.disabled = busy;
    if (busy) clear(resultHost).append(h('div', { class: 'test-result kind-pending' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ` ${text}`));
  }

  function apply(data) {
    current = data ?? null;
    if (data?.managed) {
      sourceBadge.textContent = 'Server-managed';
      sourceBadge.className = 'badge status-info';
      endpoint.value = data?.endpoint && data.endpoint !== AIDGE_DEFAULT_ENDPOINT ? data.endpoint : '';
      endpoint.disabled = true;
      apiKey.value = '';
      apiKey.disabled = true;
      apiKey.placeholder = 'Managed by the server';
      saveBtn.disabled = true;
      removeBtn.disabled = true;
      removeBtn.hidden = true;
      keyNote.textContent = data?.hasKey ? `Server key: ${data.apiKeyMasked ?? '(masked)'}` : 'No server key configured.';
      authNote.textContent = data?.authMode ? `Auth mode: ${data.authMode}` : '';
      authNote.hidden = !authNote.textContent;
      return;
    }
    endpoint.disabled = false;
    apiKey.disabled = false;
    saveBtn.disabled = false;
    removeBtn.disabled = false;
    const source = SOURCE_BADGES[data?.source] ? data.source : 'none';
    const [label, cls] = SOURCE_BADGES[source];
    sourceBadge.textContent = label;
    sourceBadge.className = `badge ${cls}`;
    endpoint.value = data?.endpoint && data.endpoint !== AIDGE_DEFAULT_ENDPOINT ? data.endpoint : '';
    apiKey.value = '';
    apiKey.placeholder = data?.hasKey ? `${data.apiKeyMasked ?? '••••'} (leave empty to keep)` : 'Paste Aidge API key';
    keyNote.textContent = source === 'stored' ? `Stored key: ${data.apiKeyMasked ?? '(masked)'}`
      : source === 'env' ? `Using the AIDGE_API_KEY environment variable (${data.apiKeyMasked ?? 'masked'}). Saving a key here overrides it.`
        : 'No key yet. Create one in the Aidge console, then paste it here.';
    authNote.textContent = data?.hasKey && data?.authMode ? `Auth mode: ${data.authMode}` : '';
    authNote.hidden = !authNote.textContent;
    removeBtn.hidden = source !== 'stored';
  }

  async function load() {
    try { apply(await api.get('/api/aidge/credentials')); } catch (err) { reportError(err, 'Could not load Aidge settings'); }
  }

  async function save() {
    const key = apiKey.value.trim();
    if (!key && !current?.hasKey) { showToast('API key is required.', 'error'); apiKey.focus(); return; }
    const body = { endpoint: endpoint.value.trim() || AIDGE_DEFAULT_ENDPOINT };
    if (key) body.apiKey = key;
    setBusy(true, 'Saving and testing…');
    let result = null;
    try {
      const res = await api.put('/api/aidge/credentials', body);
      result = res?.test ?? null;
      if (res?.credentials) apply(res.credentials); else await load();
      showToast('Aidge settings saved.', 'success');
      invalidateAidgeStatus();
    } catch (err) {
      reportError(err, 'Could not save Aidge settings');
    } finally {
      setBusy(false);
      clear(resultHost).append(renderAidgeTestResult(result) ?? '');
    }
  }

  async function test() {
    const body = {};
    if (endpoint.value.trim()) body.endpoint = endpoint.value.trim();
    if (apiKey.value.trim()) body.apiKey = apiKey.value.trim();
    setBusy(true, 'Testing Aidge connection…');
    let result = null;
    try { result = await api.post('/api/aidge/credentials/test', body); } catch (err) { reportError(err, 'Aidge test failed'); }
    setBusy(false);
    clear(resultHost).append(renderAidgeTestResult(result) ?? '');
  }

  async function removeKey() {
    const ok = await confirmAction({
      title: 'Remove Aidge key',
      message: 'Remove the stored Aidge API key? Image and Video Translation stop working unless AIDGE_API_KEY is set in the environment.',
      confirmLabel: 'Remove key',
    });
    if (!ok) return;
    try {
      apply(await api.del('/api/aidge/credentials'));
      clear(resultHost);
      showToast('Aidge key removed.', 'success');
      invalidateAidgeStatus();
    } catch (err) { reportError(err, 'Could not remove Aidge key'); }
  }

  void load();
  return el;
}
