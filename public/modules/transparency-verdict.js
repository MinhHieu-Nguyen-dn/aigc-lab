/**
 * Turns the measured alpha of an image into one plain conclusion for the reader (pure).
 */
import { formatShare, toHex } from './image-check-format.js';

/** Below this share of fully transparent pixels the background has clearly not been removed. */
const REMOVED_SHARE = 0.005;
/** A nearly invisible area this large is a background that was not cleared, not edge smoothing. */
const FAINT_SHARE = 0.05;

function paintedBackground({ checkerboard, solid }) {
  if (checkerboard) {
    return {
      kind: 'fake-checkerboard', tone: 'error', title: 'Nền ca-rô giả, không trong suốt',
      text: `Các ô ca-rô (khoảng ${checkerboard.cell} px) được vẽ thẳng vào ảnh như màu thật, không phải vùng trong suốt.`,
    };
  }
  if (solid) {
    return {
      kind: solid.white ? 'white-background' : 'solid-background', tone: 'error',
      title: solid.white ? 'Nền trắng đặc, không trong suốt' : 'Nền một màu đặc, không trong suốt',
      text: `Viền ảnh gần như phủ kín một màu ${toHex(solid.rgb)}, tức là nền chưa được tách.`,
    };
  }
  return null;
}

/**
 * @param {{counts: {total: number, transparent: number, semi: number, opaque: number,
 *     faint: number, partial: number},
 *   hasAlphaChannel: boolean|null, checkerboard: {cell: number}|null,
 *   solid: {rgb: number[], white: boolean}|null}} measured
 * @returns {{kind: string, tone: 'ok'|'warn'|'error', title: string, text: string, notes: string[]}}
 */
export function transparencyVerdict({ counts, hasAlphaChannel, checkerboard, solid }) {
  const { total, transparent, semi, opaque, faint, partial } = counts;
  const notes = [];
  if (transparent === total) {
    return { kind: 'empty', tone: 'warn', title: 'Ảnh trống hoàn toàn', text: 'Mọi pixel đều trong suốt, không có chủ thể nào.', notes };
  }
  if (faint >= total * FAINT_SHARE && faint > transparent) {
    return {
      kind: 'faint-background', tone: 'warn', title: 'Nền mờ, chưa sạch hẳn',
      text: `${formatShare(faint, total)} diện tích ảnh gần như vô hình nhưng alpha chưa về 0.`, notes,
    };
  }
  if (transparent >= total * REMOVED_SHARE) {
    if (opaque === 0) notes.push('Không có pixel nào đục hẳn: chủ thể cũng đang bán trong suốt.');
    if (checkerboard) notes.push('Phần còn lại vẫn có hoạ tiết ca-rô vẽ thẳng vào ảnh.');
    else if (solid) notes.push(`Viền ảnh vẫn phủ một màu đặc ${toHex(solid.rgb)}: có thể nền chưa được tách, chỉ vài vùng bị khoét.`);
    return {
      kind: 'transparent', tone: checkerboard || solid ? 'warn' : 'ok', title: 'Trong suốt thật',
      text: `${formatShare(transparent, total)} diện tích ảnh trong suốt hoàn toàn.`, notes,
    };
  }
  const painted = paintedBackground({ checkerboard, solid });
  if (opaque === total) {
    if (hasAlphaChannel) notes.push('File có kênh alpha nhưng mọi pixel đều đục 100%, nên kênh này không có tác dụng.');
    return {
      ...(painted ?? { kind: 'opaque', tone: 'error', title: 'Ảnh đục, không trong suốt', text: 'Không có pixel nào trong suốt hoặc bán trong suốt.' }),
      notes,
    };
  }
  if (painted) {
    notes.push(`Chỉ ${formatShare(transparent + semi, total)} pixel có độ trong suốt.`);
    return { ...painted, notes };
  }
  if (partial >= total / 2) {
    return {
      kind: 'semi-transparent', tone: 'warn', title: 'Phần lớn ảnh bán trong suốt',
      text: `${formatShare(partial, total)} diện tích ảnh nhìn xuyên được một phần, gần như không có vùng trong suốt hoàn toàn.`, notes,
    };
  }
  return {
    kind: 'mostly-opaque', tone: 'warn', title: 'Gần như không trong suốt',
    text: `Chỉ ${formatShare(transparent, total)} trong suốt hoàn toàn và ${formatShare(semi, total)} bán trong suốt; nền có vẻ chưa được tách.`, notes,
  };
}
