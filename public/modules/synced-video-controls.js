/**
 * Shared transport for focus mode: one play/pause, seek bar, restart and mute toggle driving a
 * set of <video> elements together, so outputs of different models can be watched in lockstep.
 * The longest video is the master clock; shorter videos stop at their own end.
 */
import { h, button } from './dom-helpers.js';

const SEEK_STEPS = 1000;

/** @param {HTMLVideoElement[]} videos  @returns {{el: HTMLElement, dispose: () => void}} */
export function createSyncedVideoControls(videos) {
  let muted = true;
  let seeking = false;
  const master = () => videos.reduce((a, b) => ((b.duration || 0) > (a.duration || 0) ? b : a), videos[0]);
  const playing = () => videos.some((v) => !v.paused && !v.ended);

  const playBtn = button('Play all', () => togglePlay(), { variant: 'primary' });
  const restartBtn = button('Restart', () => restart(), { title: 'Jump every video to the start and play' });
  const muteBtn = h('button', { type: 'button', class: 'btn', onClick: () => setMuted(!muted) });
  const seek = h('input', {
    type: 'range', min: 0, max: SEEK_STEPS, step: 1, value: 0, 'aria-label': 'Seek all videos',
    onInput: () => { seeking = true; seekTo(Number(seek.value) / SEEK_STEPS); },
    onChange: () => { seeking = false; },
  });
  const time = h('span', { class: 'mono small muted', 'aria-live': 'off' }, '0:00');

  function setMuted(value) {
    muted = value;
    videos.forEach((v) => { v.muted = muted; });
    // Toggle button: the label stays constant; aria-pressed (styled in CSS) carries the state.
    muteBtn.textContent = 'Mute all';
    muteBtn.setAttribute('aria-pressed', String(muted));
    muteBtn.title = muted ? 'All videos are muted' : 'Sound on for all videos';
  }

  async function playAll() {
    const results = await Promise.allSettled(videos.map((v) => (v.ended ? null : v.play())));
    // Autoplay with sound can be refused: fall back to muted playback instead of failing silently.
    if (results.some((r) => r.status === 'rejected') && !muted) {
      setMuted(true);
      await Promise.allSettled(videos.map((v) => v.play()));
    }
    sync();
  }

  function togglePlay() {
    if (playing()) videos.forEach((v) => v.pause());
    else void playAll();
    sync();
  }

  function seekTo(fraction) {
    const total = master()?.duration || 0;
    videos.forEach((v) => {
      if (!Number.isFinite(v.duration)) return;
      v.currentTime = Math.min(fraction * total, v.duration);
    });
    sync();
  }

  function restart() {
    videos.forEach((v) => { v.currentTime = 0; });
    void playAll();
  }

  function sync() {
    const m = master();
    const total = m?.duration || 0;
    const now = m?.currentTime || 0;
    playBtn.textContent = playing() ? 'Pause all' : 'Play all';
    if (!seeking) seek.value = String(total ? Math.round((now / total) * SEEK_STEPS) : 0);
    time.textContent = `${formatClock(now)} / ${formatClock(total)}`;
  }

  const events = ['play', 'pause', 'ended', 'timeupdate', 'loadedmetadata'];
  videos.forEach((v) => events.forEach((type) => v.addEventListener(type, sync)));
  setMuted(true);
  sync();

  const el = h('div', { class: 'synced-controls row', role: 'group', 'aria-label': 'Synchronized playback' },
    playBtn, restartBtn, seek, time, muteBtn);
  return {
    el,
    dispose: () => {
      videos.forEach((v) => { v.pause(); events.forEach((type) => v.removeEventListener(type, sync)); });
    },
  };
}

function formatClock(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
