/* Recorded demos: gallery + viewer launcher for /canvas/demos.
   The registry comes from api/runs: every run saved under <images>/canvas/ (seeded demos and
   live workspace runs). Picking one loads app.js in presenter share mode with WC_SHARE.view,
   so the recording plays with no deck, no API settings and no API calls.
   Wrapped in an IIFE: app.js loads into the same global scope later and declares
   its own $, esc, LANG and t, which would collide with top-level lets/consts. */
(function () {
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let LANG = localStorage.getItem('wc-lang') === 'vi' ? 'vi' : 'en';
const T = {
  title: ['Recorded demos', 'Demo đã ghi hình'],
  lead: ['Every card is a finished run, played back exactly as it was recorded: concept, reference images, storyboard, video, editing and the final ad, with the model, time and cost of each step. Nothing here calls an API.', 'Mỗi thẻ là một lượt đã chạy xong, phát lại đúng như bản ghi: ý tưởng, ảnh tham chiếu, storyboard, video, chỉnh sửa và quảng cáo hoàn chỉnh, kèm model, thời gian và chi phí từng bước. Không có lệnh gọi API nào ở đây.'],
  watch: ['Watch workflow', 'Xem quy trình'],
  result: ['View result', 'Xem kết quả'],
  complete: ['Complete', 'Hoàn tất'],
  partial: ['Partial', 'Một phần'],
  lang: ['Tiếng Việt', 'English'],
  empty: ['No recorded runs yet. Seed the demos (local: bun scripts/seed-canvas-demos.ts; hosted: node worker/scripts/seed-demos.mjs).', 'Chưa có bản ghi nào. Nạp demo (local: bun scripts/seed-canvas-demos.ts; hosted: node worker/scripts/seed-demos.mjs).'],
  loadFail: ['Could not list the recorded runs', 'Không tải được danh sách bản ghi'],
  all: ['All demos', 'Tất cả demo'],
  foot: ['Every run from the live workspace is recorded and appears here automatically.', 'Mọi lượt chạy trong không gian làm việc live đều được ghi lại và tự xuất hiện ở đây.'],
};
const t = k => T[k][LANG === 'vi' ? 1 : 0];
const fmtDur = ms => { const s = Math.max(0, Math.round((ms || 0) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const fmtMoney = v => v == null || isNaN(v) ? '' : v === 0 ? '$0' : '$' + (v >= 1 ? v.toFixed(2) : v >= 0.01 ? v.toFixed(3) : v.toFixed(4));
const ICON_FILM = '<svg class="i" viewBox="0 0 24 24" width="26" height="26"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4"/></svg>';
const ICON_GRID = '<svg class="i" viewBox="0 0 24 24" width="14" height="14"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>';
const ICON_GLOBE = '<svg class="i" viewBox="0 0 24 24" width="13" height="13"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg>';
let REG = null;

function card(r) {
  const date = r.savedAt ? new Date(r.savedAt).toLocaleString(LANG === 'vi' ? 'vi-VN' : 'en-US') : '';
  const bits = [r.video || '', r.totalMs ? fmtDur(r.totalMs) : '', fmtMoney(r.cost)].filter(Boolean).join(' · ');
  return `<article class="dg-card" data-run="${esc(r.runId)}">
    <div class="dg-thumb">${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : ICON_FILM}
      <span class="tag ${r.complete ? 'ok' : ''}">${esc(r.complete ? t('complete') : t('partial'))}</span></div>
    <h3>${esc(r.title || r.runId)}</h3>
    <div class="dg-meta"><span>${esc(r.product || '')}${r.product && date ? ' · ' : ''}${esc(date)}</span>${bits ? `<span>${esc(bits)}</span>` : ''}</div>
    <div class="dg-actions">
      <button class="btn primary sm" data-view="replay">${esc(t('watch'))}</button>
      <button class="btn ghost sm" data-view="result">${esc(t('result'))}</button>
    </div>
  </article>`;
}
function renderGallery() {
  const runs = REG?.runs || [];
  $('#gallery').innerHTML = `
  <header class="dg-head">
    <div class="dg-logo"><img src="assets/wonderclip-mark.svg" alt="WonderClip"></div>
    <div class="dg-brand"><img class="wordmark" src="assets/wonderclip-wordmark.svg" alt="WonderClip"></div>
    <span class="grow"></span>
    <button class="btn ghost sm" id="dgLang">${ICON_GLOBE} ${esc(t('lang'))}</button>
  </header>
  <h1 class="dg-title">${esc(t('title'))}</h1>
  <p class="dg-lead">${esc(t('lead'))}</p>
  ${runs.length ? `<div class="dg-grid">${runs.map(card).join('')}</div>` : `<div class="dg-note">${esc(t('empty'))}</div>`}
  <p class="dg-foot">${esc(t('foot'))}</p>`;
  $('#dgLang').onclick = () => { LANG = LANG === 'vi' ? 'en' : 'vi'; localStorage.setItem('wc-lang', LANG); renderGallery(); };
}
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src)); document.body.appendChild(s); });
}
async function openDemo(runId, view) {
  if (!REG.runs.some(r => r.runId === runId)) return;
  const url = new URL(location.href); url.search = '';
  url.searchParams.set('run', runId);
  if (view === 'result') url.searchParams.set('view', 'result');
  history.replaceState(null, '', url);
  document.body.classList.add('wc-viewer');
  window.WC_MODE = 'presenter';
  window.WC_SHARE = { run: runId, runs: REG.runs, view: view === 'result' ? 'result' : 'replay' };
  await loadScript('recording-sanitizer.js');
  await loadScript('app.js');
  const actions = document.querySelector('.topbar .actions');
  if (actions && !$('#btnDemos')) {
    actions.insertAdjacentHTML('afterbegin', `<a class="btn ghost" id="btnDemos" href="demos">${ICON_GRID} <span class="lbl-hide">${esc(t('all'))}</span></a>`);
  }
}
(async function init() {
  try {
    const r = await fetch('api/runs', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    REG = await r.json();
  } catch (e) {
    $('#gallery').innerHTML = `<div class="dg-note">${esc(t('loadFail'))}: ${esc(e.message)}</div>`;
    return;
  }
  const q = new URLSearchParams(location.search);
  const want = q.get('run');
  if (want && REG.runs.some(r => r.runId === want)) { openDemo(want, q.get('view')); return; }
  renderGallery();
  $('#gallery').addEventListener('click', e => {
    const b = e.target.closest('[data-view]'); if (!b) return;
    const c = b.closest('[data-run]'); if (!c) return;
    openDemo(c.dataset.run, b.dataset.view);
  });
})();
})();
