/**
 * "So pixel" tool: compares a before and an after image pixel by pixel, shows where they differ
 * and how much, and checks the transparency of the "after" image. Everything runs in this browser.
 */
import { h, clear, emptyState, loadingState } from './dom-helpers.js';
import { createImageCheckWorker, createLatestRunner } from './image-check-worker-client.js';
import { createRange, renderStatRows } from './image-check-widgets.js';
import { createPixelDiffInputs } from './pixel-diff-inputs.js';
import { createPixelDiffStage } from './pixel-diff-stage.js';
import { createTransparencyPanel } from './transparency-panel.js';
import { formatCount, formatShare } from './image-check-format.js';

/** Kept while the app is open. The default ignores the faint noise of lossy compression. */
const choice = { threshold: 10 };

function describeResult(stats, area) {
  const total = stats.width * stats.height;
  const { box } = area;
  return renderStatRows([
    ['Pixel thay đổi', `${formatShare(area.changed, total)} (${formatCount(area.changed)})`, 'Pixel có mức khác lớn hơn ngưỡng'],
    ['Vùng thay đổi', box ? `x ${box.x}, y ${box.y}, ${box.width}×${box.height} px` : 'Không có', 'Khung nhỏ nhất chứa mọi pixel thay đổi'],
    ['Khác lớn nhất', `${stats.max} / 255`, 'Không phụ thuộc ngưỡng'],
    ['Khác trung bình', `${stats.mean.toFixed(3)} / 255`, 'Trung bình mức khác của mọi pixel, không phụ thuộc ngưỡng'],
    ['PSNR', stats.psnr === Infinity ? '∞ (giống hệt)' : `${stats.psnr.toFixed(2)} dB`, `Tính trên ${stats.channels === 3 ? 'RGB' : 'RGBA'}; càng cao càng giống`],
    ['So ở kích thước', `${stats.width}×${stats.height}`],
  ]);
}

export function mountPixelDiffView(main) {
  const worker = createImageCheckWorker();
  const inputs = createPixelDiffInputs({ worker, onChange: () => void compare() });
  const alpha = createTransparencyPanel({ worker, slot: 'after' });
  const stage = createPixelDiffStage({
    readPixel: (pixel) => worker.request('pixel', pixel),
    alphaElement: alpha.element,
    onModeChange: () => syncPanels(),
  });
  let analysed = null;
  let stats = null;
  let generation = 0;

  const statsHost = h('div', { 'aria-live': 'polite' });
  const results = h('div', { class: 'panel stack', hidden: true },
    createRange({ id: 'diff-threshold', label: 'Ngưỡng: bỏ qua mức khác ≤', min: 0, max: 128, value: choice.threshold, onInput: (v) => { choice.threshold = v; void applyThreshold(v); } }),
    statsHost,
    h('p', { class: 'field-note' }, 'Mức khác của một pixel là chênh lệch lớn nhất trong các kênh R, G, B và alpha. Màu được nhân với alpha trước khi so, nên màu ẩn dưới vùng trong suốt không bị tính.'));
  const placeholder = h('div', { class: 'panel' }, emptyState('Chưa có ảnh sau', 'Chọn ảnh, hoặc bấm "So pixel · Trong suốt" dưới ảnh kết quả trong một task.'));
  const openAlpha = h('button', { type: 'button', class: 'btn', onClick: () => { stage.pick('alpha'); stage.focusMode(); } }, 'Xem độ trong suốt');
  const summary = h('section', { class: 'stack imgcheck-alpha-summary', 'aria-label': 'Độ trong suốt của ảnh sau' },
    h('span', { class: 'field-label' }, 'Độ trong suốt của ảnh sau'), alpha.verdict, openAlpha);
  stage.element.hidden = true;

  /** The left column follows the mode: comparison figures, or transparency details. */
  function syncPanels() {
    const alphaMode = stage.mode() === 'alpha';
    results.hidden = alphaMode || !stats;
    alpha.stats.hidden = !alphaMode;
    openAlpha.hidden = alphaMode;
    summary.classList.toggle('imgcheck-compact', !alphaMode);
  }

  const applyThreshold = createLatestRunner(async (threshold) => {
    const mine = generation;
    if (!stats) return;
    try {
      const area = await worker.request('diffView', { threshold });
      if (mine !== generation) return;
      stage.setDifference(area, stats);
      clear(statsHost).append(describeResult(stats, area));
    } catch (err) {
      if (mine === generation) clear(statsHost).append(h('p', { class: 'field-note error' }, err.message));
    }
  });

  function wait(content) {
    stage.setMessage(content);
    syncPanels();
  }

  async function compare() {
    const mine = ++generation;
    stats = null;
    const after = inputs.after();
    if (after !== analysed) {
      analysed = after;
      void alpha.analyse(after);
    }
    summary.hidden = !after;
    placeholder.hidden = Boolean(after);
    stage.element.hidden = !after;
    stage.setCanCompare(inputs.hasBefore());
    const images = inputs.images();
    const sizeOf = inputs.sizeOf();
    if (!images) { wait(emptyState('Cần hai ảnh để so', 'Chọn ảnh trước và ảnh sau.')); return; }
    if (!sizeOf) { wait(emptyState('Chọn kích thước để so', 'Hai ảnh khác kích thước. Chọn cách co giãn ở cột bên trái.')); return; }
    wait(loadingState('Đang so pixel…'));
    try {
      const result = await worker.request('compare', { sizeOf });
      if (mine !== generation) return;
      stats = result;
    } catch (err) {
      if (mine === generation) wait(emptyState('Không so được hai ảnh', err.message));
      return;
    }
    stage.setImages(images.before, images.after, stats);
    syncPanels();
    clear(statsHost).append(loadingState());
    void applyThreshold(choice.threshold);
  }

  main.append(h('div', { class: 'tl-view' },
    h('header', { class: 'project-header tl-header-text' }, h('h1', {}, 'So pixel'),
      h('p', { class: 'muted' }, 'So hai ảnh theo từng pixel để thấy chỗ nào đã đổi, và xem ảnh sau có nền trong suốt thật không. Ảnh được xử lý ngay trong trình duyệt, không gửi đi đâu.')),
    h('div', { class: 'imgcheck-layout' },
      h('div', { class: 'stack' }, inputs.element, summary, results, alpha.stats), h('div', { class: 'imgcheck-stage' }, placeholder, stage.element))));
  inputs.start();

  return () => { generation++; inputs.dispose(); stage.dispose(); alpha.dispose(); worker.dispose(); };
}
