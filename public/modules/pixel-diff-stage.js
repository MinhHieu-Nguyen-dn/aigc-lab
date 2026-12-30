/**
 * Picture area of the pixel diff tool: heatmap over the "after" image, both images side by side
 * with the same zoom, or a before/after slider. Hovering shows the exact values of one pixel.
 * A fourth mode shows the transparency of the "after" image and works without a "before" one.
 */
import { h } from './dom-helpers.js';
import { createBeforeAfterSlider } from './before-after-compare-slider.js';
import { createBitmapCanvas, createRange, createSegmented } from './image-check-widgets.js';
import { createLatestRunner } from './image-check-worker-client.js';
import { createZoomGroup } from './synced-zoom-viewport.js';
import { toHex } from './image-check-format.js';

const DIFF_MODES = [['heatmap', 'Heatmap'], ['side', 'Cạnh nhau'], ['slider', 'Thanh trượt']];
const MODES = [...DIFF_MODES, ['alpha', 'Trong suốt']];

/** Choices kept while the app is open. */
const choice = { mode: 'heatmap', opacity: 90 };

const describe = ([r, g, b, a]) => `${toHex([r, g, b])} alpha ${a}`;

/**
 * @param {{readPixel: (p: {x: number, y: number}) => Promise<object>, alphaElement: HTMLElement,
 *   onModeChange: (mode: string) => void}} opts `onModeChange` runs when the user picks a mode.
 */
export function createPixelDiffStage({ readPixel, alphaElement, onModeChange }) {
  let box = null;
  let canCompare = false;
  let waiting = true;
  let hovered = null;
  const heat = createBitmapCanvas('imgcheck-heat');
  const outline = h('div', { class: 'imgcheck-outline', hidden: true });
  const readout = h('p', { class: 'mono small imgcheck-readout' });
  const showPixel = createLatestRunner(async (pixel) => {
    if (!pixel) return;
    try {
      const { before, after, difference } = await readPixel(pixel);
      if (hovered) readout.textContent = `(${pixel.x}, ${pixel.y})  trước ${describe(before)}  sau ${describe(after)}  khác ${difference}`;
    } catch { readout.textContent = ''; } // the images were replaced while the mouse moved
  });
  const idle = 'Rê chuột lên ảnh để xem giá trị từng pixel.';
  const zoom = createZoomGroup({
    onHover: (pixel) => { hovered = pixel; if (pixel) void showPixel(pixel); else readout.textContent = idle; },
  });
  readout.textContent = idle;
  const heatView = zoom.createViewport({ label: 'Heatmap khác biệt trên ảnh sau' });
  const beforeView = zoom.createViewport({ label: 'Ảnh trước', tag: 'Trước' });
  const afterView = zoom.createViewport({ label: 'Ảnh sau', tag: 'Sau' });

  const side = h('div', { class: 'imgcheck-side' }, beforeView.element, afterView.element);
  const slider = h('div', { class: 'imgcheck-slider' });
  const modes = createSegmented({ label: 'Cách xem', options: MODES, initial: choice.mode, onPick: (id) => pick(id) });
  const opacity = createRange({ id: 'heat-opacity', label: 'Độ đậm heatmap %', min: 10, max: 100, value: choice.opacity, onInput: (v) => { choice.opacity = v; applyOpacity(); } });
  const goToChange = h('button', { type: 'button', class: 'btn', onClick: () => { if (box) zoom.frame(box); } }, 'Tới vùng thay đổi');
  const zoomBar = h('div', { class: 'row' }, zoom.controls, goToChange);

  function applyOpacity() { heat.canvas.style.opacity = String(choice.opacity / 100); }
  const message = h('div', {});
  const hint = h('p', { class: 'field-note' }, 'Chọn thêm ảnh trước để dùng Heatmap, Cạnh nhau và Thanh trượt.');

  // Without a "before" image only transparency can be shown; the user's choice is kept for later.
  const mode = () => (canCompare ? choice.mode : 'alpha');
  function showMode() {
    const current = mode();
    const ready = current !== 'alpha' && !waiting;
    modes.select(current);
    modes.setDisabled(DIFF_MODES.map(([id]) => id), !canCompare);
    hint.hidden = canCompare;
    alphaElement.hidden = current !== 'alpha';
    message.hidden = current === 'alpha' || !waiting;
    heatView.element.hidden = !ready || current !== 'heatmap';
    opacity.hidden = !ready || current !== 'heatmap';
    side.hidden = !ready || current !== 'side';
    slider.hidden = !ready || current !== 'slider';
    zoomBar.hidden = readout.hidden = !ready || current === 'slider';
  }
  function pick(id) {
    choice.mode = id;
    showMode();
    onModeChange(mode());
  }

  const element = h('div', { class: 'panel stack' },
    h('div', { class: 'row between' }, modes.element, opacity), hint, message, zoomBar, heatView.element, side, slider, readout, alphaElement);
  applyOpacity();
  showMode();

  return {
    element,
    mode,
    pick,
    /** Move focus to the active mode button, for controls that hide themselves after picking a mode. */
    focusMode() { modes.element.querySelector('[aria-pressed="true"]')?.focus(); },
    /** Whether a "before" image was chosen, which the three comparison modes need. */
    setCanCompare(value) { canCompare = value; showMode(); },
    /** Put `content` in place of the comparison while there is no result to draw. */
    setMessage(content) { waiting = true; message.replaceChildren(content); showMode(); },
    /** Show a new pair; both are drawn at `size`, the size they were compared at. */
    setImages(before, after, size) {
      const picture = (image, className) => h('img', { src: image.url, alt: '', draggable: false, class: className });
      box = null;
      outline.hidden = true;
      // Shown before the layers are placed: a hidden viewport cannot be measured.
      waiting = false;
      showMode();
      zoom.reset();
      heatView.setLayers([picture(after, 'imgcheck-dimmed'), heat.canvas, outline], size);
      beforeView.setLayers([picture(before)], size);
      afterView.setLayers([picture(after)], size);
      const compare = createBeforeAfterSlider({ beforeUrl: before.url, afterUrl: after.url, beforeLabel: 'Trước', afterLabel: 'Sau' });
      compare.style.setProperty('--ratio', String(size.width / size.height));
      slider.replaceChildren(compare);
    },
    /** Update the heatmap and the outline of the changed area, both given in compared pixels. */
    setDifference({ heatmap, box: area }, size) {
      heat.show(heatmap);
      box = area;
      outline.hidden = !area;
      goToChange.disabled = !area;
      if (!area) return;
      const percent = (v, total) => `${(v / total) * 100}%`;
      Object.assign(outline.style, {
        left: percent(area.x, size.width), top: percent(area.y, size.height),
        width: percent(area.width, size.width), height: percent(area.height, size.height),
      });
    },
    dispose: () => zoom.dispose(),
  };
}
