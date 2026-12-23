/**
 * Lifetime controls shared by the task and project share dialogs:
 *  - createShareHoursField: "Hiệu lực (giờ)" input (1-168, default 72) with quick picks, showing the
 *    resulting expiry and warning when the oldest selected result's media is deleted first;
 *  - createShareExpiryEditor: "Sửa hạn" on an active link, setting its total lifetime counted from
 *    creation through PATCH /api/shares/:id (the link URL does not change).
 * Limits mirror the Worker (lib/share-expiry.ts); the server re-validates everything.
 */
import { h, button } from './dom-helpers.js';
import { api, enc } from './api-client.js';
import { formatDateTime, toEpochMs } from './format-helpers.js';
import { reportError, showToast } from './toast-notifications.js';

export const DEFAULT_SHARE_HOURS = 72;
const MIN_HOURS = 1;
const MAX_HOURS = 168;
const QUICK_HOURS = [24, 72, 168];
const HOUR_MS = 3600_000;
/** R2 keeps generated media this long after it was written (lifecycle on assets/). */
const MEDIA_RETENTION_MS = 8 * 24 * HOUR_MS;
const RANGE_ERROR = `Nhập số giờ nguyên từ ${MIN_HOURS} đến ${MAX_HOURS}.`;

/** The input's value as whole hours in range, or null. */
export function parseHours(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const hours = Number(text);
  return hours >= MIN_HOURS && hours <= MAX_HOURS ? hours : null;
}

function hoursInput(value, label) {
  return h('input', {
    type: 'number', min: String(MIN_HOURS), max: String(MAX_HOURS), step: '1', inputmode: 'numeric',
    value: String(value), class: 'share-hours-input', 'aria-label': label,
  });
}

/**
 * @param {{oldestSelectedAt?: () => (string|null), onChange?: () => void}} opts — creation time of the
 *   oldest selected result; onChange runs whenever the user edits the hours (typing or a quick button)
 * @returns {{el: HTMLElement, hours: () => (number|null), refresh: () => void}}
 */
export function createShareHoursField({ oldestSelectedAt, onChange } = {}) {
  const input = hoursInput(DEFAULT_SHARE_HOURS, 'Hiệu lực của link (giờ)');
  const note = h('p', { class: 'field-note share-hours-note', 'aria-live': 'polite' });
  const quick = QUICK_HOURS.map((hours) => button(`${hours}h`, () => { input.value = String(hours); refresh(); onChange?.(); }, { variant: 'ghost' }));

  /** Write the note only when it changes, so the aria-live region is not re-announced every tick. */
  function setNote(text, kind) {
    if (note.textContent !== text) note.textContent = text;
    note.classList.toggle('error', kind === 'error');
    note.classList.toggle('warn', kind === 'warn');
  }

  function refresh() {
    const hours = parseHours(input.value);
    if (hours === null) {
      setNote(RANGE_ERROR, 'error');
      return;
    }
    const expiresAt = Date.now() + hours * HOUR_MS;
    const oldest = oldestSelectedAt?.();
    const mediaGoneAt = oldest ? toEpochMs(oldest) + MEDIA_RETENTION_MS : NaN;
    if (Number.isFinite(mediaGoneAt) && mediaGoneAt < expiresAt) {
      setNote(`Link hết hạn lúc ${formatDateTime(expiresAt)}, nhưng ảnh/video của kết quả tạo lúc ${formatDateTime(oldest)} bị xoá lúc ${formatDateTime(mediaGoneAt)}, trước khi link hết hạn.`, 'warn');
    } else {
      setNote(`Link hết hạn lúc ${formatDateTime(expiresAt)}. Ảnh/video kết quả được lưu 8 ngày kể từ lúc tạo ra (ảnh tham chiếu tính từ lúc tải lên).`, '');
    }
  }

  input.addEventListener('input', () => { refresh(); onChange?.(); });
  refresh();
  const el = h('div', { class: 'field share-hours' },
    h('span', { class: 'field-label' }, `Hiệu lực (giờ, ${MIN_HOURS}–${MAX_HOURS})`),
    h('div', { class: 'row share-hours-row' }, input, ...quick),
    note);
  return { el, hours: () => parseHours(input.value), refresh };
}

/**
 * "Sửa hạn" for one active link: a toggle button and an inline panel.
 * @param {{id: string, createdAt: string, expiresAt: string}} share
 * @param {() => Promise<void>|void} onSaved — reload the active list after a change
 * @returns {{toggle: HTMLElement, panel: HTMLElement}}
 */
export function createShareExpiryEditor(share, onSaved) {
  const createdMs = toEpochMs(share.createdAt);
  const currentHours = Math.round((toEpochMs(share.expiresAt) - createdMs) / HOUR_MS);
  const input = hoursInput(Math.min(Math.max(currentHours || DEFAULT_SHARE_HOURS, MIN_HOURS), MAX_HOURS), 'Tổng thời gian của link tính từ lúc tạo (giờ)');
  const note = h('p', { class: 'field-note', 'aria-live': 'polite' });
  const saveBtn = button('Lưu', () => void save(), { variant: 'primary' });
  const panel = h('div', { class: 'stack share-expiry-editor', hidden: true },
    h('span', { class: 'field-label' }, `Tổng thời gian từ lúc tạo (${formatDateTime(share.createdAt)}), giờ`),
    h('div', { class: 'row share-hours-row' }, input,
      ...QUICK_HOURS.map((hours) => button(`${hours}h`, () => { input.value = String(hours); refresh(); }, { variant: 'ghost' })),
      saveBtn, button('Huỷ', () => { panel.hidden = true; }, { variant: 'ghost' })),
    note);

  /** The new expiry time, or null with the reason shown. */
  function refresh() {
    const hours = parseHours(input.value);
    note.classList.remove('error');
    const expiresAt = hours === null ? NaN : createdMs + hours * HOUR_MS;
    const problem = hours === null ? RANGE_ERROR
      : expiresAt <= Date.now() ? `Link đã tạo hơn ${hours} giờ trước; chọn thời gian dài hơn.` : '';
    note.textContent = problem || `Hạn mới: ${formatDateTime(expiresAt)}.`;
    note.classList.toggle('error', !!problem);
    saveBtn.disabled = !!problem;
    return problem ? null : hours;
  }

  async function save() {
    const hours = refresh();
    if (hours === null) return;
    saveBtn.disabled = true;
    try {
      await api.patch(`/api/shares/${enc(share.id)}`, { hours });
      showToast('Đã đổi hạn link', 'success');
      await onSaved();
    } catch (err) {
      reportError(err, 'Không đổi được hạn link');
      saveBtn.disabled = false;
      // The link may have been revoked or expired meanwhile: reload so a dead row disappears.
      await onSaved();
    }
  }

  input.addEventListener('input', refresh);
  const toggle = button('Sửa hạn', () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) { refresh(); input.focus(); }
  }, { variant: 'ghost' });
  return { toggle, panel };
}
