/**
 * Transparency analysis of one loaded image: verdict, pixel counts, and the picture over several
 * backgrounds or as an alpha mask, with leftover haze marked. Used by the transparency tool and by
 * the "Trong suốt" mode of the pixel diff tool.
 */
import { h, clear, emptyState, loadingState } from './dom-helpers.js';
import { createLatestRunner } from './image-check-worker-client.js';
import { createBitmapCanvas, createRange, createSegmented, renderStatRows } from './image-check-widgets.js';
import { createZoomGroup } from './synced-zoom-viewport.js';
import { formatCount, formatShare } from './image-check-format.js';

const VIEWS = [['checker', 'Ca-rô'], ['black', 'Đen'], ['white', 'Trắng'], ['custom', 'Màu khác'], ['mask', 'Chỉ alpha']];
const HAZE_CEILING = 32;

/** Choices kept while the app is open, so reopening the tool does not reset them. */
const choice = { view: 'checker', colour: '#00a86b', ceiling: HAZE_CEILING, marks: true };

const alphaChannelText = (has) => (has === null ? 'Không xác định' : has ? 'Có' : 'Không');

/**
 * @param {{worker: object, slot: 'image'|'after'}} opts `slot` is the worker slot holding the image.
 *   The caller places `element` (picture and its controls), `verdict` and `stats`.
 */
export function createTransparencyPanel({ worker, slot }) {
  const zoom = createZoomGroup();
  const viewport = zoom.createViewport({ label: 'Xem độ trong suốt' });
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
  const message = h('div', {});
  const body = h('div', { class: 'stack', hidden: true },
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

  /** Show the image now in the slot; `image` is its description, or null to clear the panel. */
  async function analyse(image) {
    const mine = ++generation;
    analysis = null;
    body.hidden = true;
    clear(verdictHost);
    clear(statsHost);
    clear(message);
    marks.clear();
    hazeNote.textContent = '';
    if (!image) return;
    message.append(loadingState('Đang phân tích…'));
    try {
      const result = await worker.request('transparency', { slot });
      if (mine !== generation) return;
      analysis = result;
    } catch (err) {
      if (mine === generation) clear(message).append(emptyState('Không phân tích được ảnh', err.message));
      return;
    }
    renderResult(image);
    mask.show(analysis.mask);
    picture = h('img', { src: image.url, alt: image.name, draggable: false });
    clear(message);
    body.hidden = false;
    zoom.reset();
    viewport.setLayers([picture, mask.canvas, marks.canvas], image);
    showView();
    void updateHaze(choice.ceiling);
  }

  return {
    element: h('div', {}, message, body),
    verdict: verdictHost,
    stats: statsHost,
    analyse,
    dispose() { generation++; zoom.dispose(); },
  };
}
