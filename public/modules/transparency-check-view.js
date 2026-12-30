/**
 * "Kiểm tra trong suốt" tool: tells whether one image is really transparent. Everything runs in
 * this browser.
 */
import { h, emptyState } from './dom-helpers.js';
import { checkSources } from './image-check-sources.js';
import { createImageSlot } from './image-slot-loader.js';
import { createImageCheckWorker } from './image-check-worker-client.js';
import { createTransparencyPanel } from './transparency-panel.js';

export function mountTransparencyCheckView(main) {
  const worker = createImageCheckWorker();
  const slot = createImageSlot({ slot: 'image', label: 'Ảnh cần kiểm tra', worker, onChange: () => show() });
  const panel = createTransparencyPanel({ worker, slot: 'image' });
  const placeholder = h('div', { class: 'panel' }, emptyState('Chưa có ảnh', 'Chọn một ảnh để kiểm tra. Với ảnh kết quả của task, bấm "So pixel · Trong suốt" dưới ảnh.'));
  const stage = h('div', { class: 'panel', hidden: true }, panel.element);

  function show() {
    const image = slot.image();
    placeholder.hidden = Boolean(image);
    stage.hidden = !image;
    void panel.analyse(image);
  }

  main.append(h('div', { class: 'tl-view' },
    h('header', { class: 'project-header tl-header-text' }, h('h1', {}, 'Kiểm tra trong suốt'),
      h('p', { class: 'muted' }, 'Xem ảnh có nền trong suốt thật hay không. Ảnh được xử lý ngay trong trình duyệt, không gửi đi đâu.')),
    h('div', { class: 'imgcheck-layout' },
      h('div', { class: 'stack' }, slot.element, panel.verdict, panel.stats), h('div', { class: 'imgcheck-stage' }, placeholder, stage))));
  void slot.set(checkSources.image);

  return () => { slot.dispose(); panel.dispose(); worker.dispose(); };
}
