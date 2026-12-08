/* Presenter page loader: lists the recorded runs on disk (api/runs), then starts app.js + deck.js
   in presenter share mode on the run named by ?run= (or the newest complete one). Wrapped in an
   IIFE because app.js declares its own globals in the same scope. */
(function () {
'use strict';
// async = false keeps execution order: deck.js runs right after app.js, before app.js's init resumes.
function loadScripts(srcs) {
  for (const src of srcs) { const s = document.createElement('script'); s.src = src; s.async = false; document.body.appendChild(s); }
}
function showNote(text) {
  const el = document.createElement('div');
  el.className = 'dg-note';
  el.style.cssText = 'margin:48px auto;max-width:640px;padding:16px';
  el.textContent = text;
  const link = document.createElement('a');
  link.href = './'; link.textContent = ' Open the live workspace';
  el.appendChild(link);
  document.body.appendChild(el);
}
(async function init() {
  let runs;
  try {
    const r = await fetch('api/runs', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    runs = (await r.json()).runs || [];
  } catch (e) { showNote('Could not list the recorded runs: ' + e.message + '.'); return; }
  if (!runs.length) { showNote('No recorded runs yet. Seed the demos (bun scripts/seed-canvas-demos.ts <recordings dir>) or finish a run in the live workspace.'); return; }
  const want = new URLSearchParams(location.search).get('run');
  const pick = runs.find(r => r.runId === want) || runs.find(r => r.complete) || runs[0];
  window.WC_MODE = 'presenter';
  window.WC_SHARE = { run: pick.runId, runs };
  loadScripts(['recording-sanitizer.js', 'app.js', 'deck.js']);
})();
})();
