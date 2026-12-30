/**
 * "Kiểm tra trong suốt" tool: tells whether an image is really transparent, shows it over several
 * backgrounds or as an alpha mask, and marks leftover haze. Everything runs in this browser.
 */
import { h, clear, emptyState, loadingState } from './dom-helpers.js';
import { checkSources } from './image-check-sources.js';
import { createImageSlot } from './image-slot-loader.js';
import { createImageCheckWorker, createLatestRunner } from './image-check-worker-client.js';
import { createBitmapCanvas, createRange, createSegmented, renderStatRows } from './image-check-widgets.js';
import { createZoomGroup } from './synced-zoom-viewport.js';
import { formatCount, formatShare } from './image-check-format.js';

const VIEWS = [['checker', 'Ca-rô'], ['black', 'Đen'], ['white', 'Trắng'], ['custom', 'Màu khác'], ['mask', 'Chỉ alpha']];
const HAZE_CEILING = 32;

/** Choices kept while the app is open, so reopening the tool does not reset them. */
const choice = { view: 'checker', colour: '#00a86b', ceiling: HAZE_CEILING, marks: true };

const alphaChannelText = (has) => (has === null ? 'Không xác định' : has ? 'Có' : 'Không');

export function mountTransparencyCheckView(main) {
  const worker = createImageCheckWorker();
  const slot = createImageSlot({ slot: 'image', label: 'Ảnh cần kiểm tra', worker, onChange: () => void analyse() });
  const zoom = createZoomGroup();
  const viewport = zoom.createViewport({ label: 'Xem ảnh' });
  const mask = createBitmapCanvas();
  const marks = createBitmapCanvas('imgcheck-marks');
  let picture = null;
  let analysis = null;
  let generation = 0;

  const verdictHost = h('div', { 'aria-live': 'polite' });
  const statsHost = h('div', {});
  const hazeNote = h('p', { class: 'field-note', 'aria-live': 'polite' });
  const colour = h('input', { type: 'color', value: choice.colour, 'aria-label': 'Màu nền', onInput: () => { choice.colour = colour.value; choice.view = 'custom'; views.select('custom'); showView(); } });
  const views = createSegmented({ label: 'Nền xem', options: VIEWS, initial: choice.view, onPick: (id) => { choice.view = id; showView(); } });
  const showMarks = h('input', { type: 'checkbox', checked: choice.marks, onChange: () => { choice.marks = showMarks.checked; showView(); } });
  const placeholder = h('div', { class: 'panel' });
  const stage = h('div', { class: 'panel stack', hidden: true },
    h('div', { class: 'row' }, views.element, colour), zoom.controls, viewport.element,
    h('div', { class: 'row between' },
      h('label', { class: 'check-field' }, showMarks, h('span', {}, 'Đánh dấu pixel mờ sót lại ', h('span', { class: 'imgcheck-swatch', 'aria-hidden': 'true' }))),
      createRange({ id: 'haze-ceiling', label: 'Coi là mờ khi alpha ≤', min: 1, max: 127, value: choice.ceiling, onInput: (v) => { choice.ceiling = v; void updateHaze(v); } })),
    hazeNote);

  function showView() {
    viewport.area.dataset.background = choice.view;
    viewport.area.style.setProperty('--imgcheck-colour', choice.colour);
    if (picture) picture.hidden = choice.view === 'mask';
    mask.canvas.hidden = choice.view !== 'mask';
    marks.canvas.hidden = !choice.marks;
  }

  const updateHaze = createLatestRunner(async (ceiling) => {
    const mine = generation;
    if (!analysis) return;
    try {
      const { count, marks: bitmap } = await worker.request('haze', { ceiling });
      if (mine !== generation) return;
      marks.show(bitmap);
      hazeNote.textContent = count
        ? `${formatCount(count)} pixel (${formatShare(count, analysis.counts.total)}) có alpha 1–${ceiling} nằm tách khỏi chủ thể: có thể là nền sót lại, hoặc bóng đổ mềm có chủ ý. Dấu trên ảnh lớn được vẽ to hơn pixel thật cho dễ thấy.`
        : `Không có pixel mờ (alpha 1–${ceiling}) nào nằm tách khỏi chủ thể.`;
    } catch (err) {
      if (mine === generation) hazeNote.textContent = err.message;
    }
  });

  function renderResult(image) {
    const { counts, verdict } = analysis;
    clear(verdictHost).append(h('div', { class: `panel stack imgcheck-verdict imgcheck-${verdict.tone}`, dataset: { verdict: verdict.kind } },
      h('strong', {}, verdict.title), h('p', {}, verdict.text), verdict.notes.map((n) => h('p', { class: 'small' }, n))));
    clear(statsHost).append(h('div', { class: 'panel' }, renderStatRows([
      ['Trong suốt hoàn toàn', formatShare(counts.transparent, counts.total), 'alpha = 0'],
      ['Bán trong suốt', formatShare(counts.semi, counts.total), 'alpha từ 1 đến 254'],
      ['Đục', formatShare(counts.opaque, counts.total), 'alpha = 255'],
      ['Kích thước', `${image.width}×${image.height}`],
      ['Loại file', image.format, 'Đọc từ nội dung file, không theo đuôi file'],
      ['Kênh alpha', alphaChannelText(image.hasAlphaChannel)],
    ])));
  }

  async function analyse() {
    const mine = ++generation;
    const image = slot.image();
    analysis = null;
    stage.hidden = true;
    placeholder.hidden = false;
    clear(verdictHost);
    clear(statsHost);
    clear(placeholder).append(image ? loadingState('Đang phân tích…') : emptyState('Chưa có ảnh', 'Chọn một ảnh, hoặc bấm "Kiểm tra trong suốt" dưới ảnh kết quả trong một task.'));
    if (!image) return;
    try {
      const result = await worker.request('transparency');
      if (mine !== generation) return;
      analysis = result;
    } catch (err) {
      if (mine === generation) clear(placeholder).append(emptyState('Không phân tích được ảnh', err.message));
      return;
    }
    renderResult(image);
    mask.show(analysis.mask);
    picture = h('img', { src: image.url, alt: image.name, draggable: false });
    placeholder.hidden = true;
    stage.hidden = false;
    zoom.reset();
    viewport.setLayers([picture, mask.canvas, marks.canvas], image);
    showView();
    void updateHaze(choice.ceiling);
  }

  main.append(h('div', { class: 'tl-view' },
    h('header', { class: 'project-header tl-header-text' }, h('h1', {}, 'Kiểm tra trong suốt'),
      h('p', { class: 'muted' }, 'Xem ảnh có nền trong suốt thật hay không. Ảnh được xử lý ngay trong trình duyệt, không gửi đi đâu.')),
    h('div', { class: 'imgcheck-layout' },
      h('div', { class: 'stack' }, slot.element, verdictHost, statsHost), h('div', { class: 'imgcheck-stage' }, placeholder, stage))));
  void slot.set(checkSources.image);

  return () => { generation++; slot.dispose(); zoom.dispose(); worker.dispose(); };
}
