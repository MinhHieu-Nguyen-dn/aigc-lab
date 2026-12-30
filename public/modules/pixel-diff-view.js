/**
 * "So pixel" tool: compares a before and an after image pixel by pixel, shows where they differ
 * and how much. Everything runs in this browser.
 */
import { h, clear, emptyState, loadingState } from './dom-helpers.js';
import { createImageCheckWorker, createLatestRunner } from './image-check-worker-client.js';
import { createRange, renderStatRows } from './image-check-widgets.js';
import { createPixelDiffInputs } from './pixel-diff-inputs.js';
import { createPixelDiffStage } from './pixel-diff-stage.js';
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
  const stage = createPixelDiffStage({ readPixel: (pixel) => worker.request('pixel', pixel) });
  let stats = null;
  let generation = 0;

  const statsHost = h('div', { 'aria-live': 'polite' });
  const results = h('div', { class: 'panel stack', hidden: true },
    createRange({ id: 'diff-threshold', label: 'Ngưỡng: bỏ qua mức khác ≤', min: 0, max: 128, value: choice.threshold, onInput: (v) => { choice.threshold = v; void applyThreshold(v); } }),
    statsHost,
    h('p', { class: 'field-note' }, 'Mức khác của một pixel là chênh lệch lớn nhất trong các kênh R, G, B và alpha. Màu được nhân với alpha trước khi so, nên màu ẩn dưới vùng trong suốt không bị tính.'));
  const placeholder = h('div', { class: 'panel' });
  stage.element.hidden = true;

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
    results.hidden = true;
    stage.element.hidden = true;
    placeholder.hidden = false;
    clear(placeholder).append(content);
  }

  async function compare() {
    const mine = ++generation;
    stats = null;
    const images = inputs.images();
    const sizeOf = inputs.sizeOf();
    if (!images) { wait(emptyState('Cần hai ảnh để so', 'Chọn ảnh trước và ảnh sau, hoặc bấm "So pixel" dưới ảnh kết quả trong một task.')); return; }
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
    placeholder.hidden = true;
    results.hidden = false;
    stage.element.hidden = false;
    stage.setImages(images.before, images.after, stats);
    clear(statsHost).append(loadingState());
    void applyThreshold(choice.threshold);
  }

  main.append(h('div', { class: 'tl-view' },
    h('header', { class: 'project-header tl-header-text' }, h('h1', {}, 'So pixel'),
      h('p', { class: 'muted' }, 'So hai ảnh theo từng pixel để thấy chỗ nào đã đổi. Ảnh được xử lý ngay trong trình duyệt, không gửi đi đâu.')),
    h('div', { class: 'imgcheck-layout' },
      h('div', { class: 'stack' }, inputs.element, results), h('div', { class: 'imgcheck-stage' }, placeholder, stage.element))));
  inputs.start();

  return () => { generation++; inputs.dispose(); stage.dispose(); worker.dispose(); };
}
