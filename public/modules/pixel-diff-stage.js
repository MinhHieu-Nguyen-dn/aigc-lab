/**
 * Picture area of the pixel diff tool: heatmap over the "after" image, both images side by side
 * with the same zoom, or a before/after slider. Hovering shows the exact values of one pixel.
 */
import { h } from './dom-helpers.js';
import { createBeforeAfterSlider } from './before-after-compare-slider.js';
import { createBitmapCanvas, createRange, createSegmented } from './image-check-widgets.js';
import { createLatestRunner } from './image-check-worker-client.js';
import { createZoomGroup } from './synced-zoom-viewport.js';
import { toHex } from './image-check-format.js';

const MODES = [['heatmap', 'Heatmap'], ['side', 'Cạnh nhau'], ['slider', 'Thanh trượt']];

/** Choices kept while the app is open. */
const choice = { mode: 'heatmap', opacity: 90 };

const describe = ([r, g, b, a]) => `${toHex([r, g, b])} alpha ${a}`;

/** @param {{readPixel: (p: {x: number, y: number}) => Promise<object>}} opts */
export function createPixelDiffStage({ readPixel }) {
  let box = null;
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
  const modes = createSegmented({ label: 'Cách xem', options: MODES, initial: choice.mode, onPick: (mode) => { choice.mode = mode; showMode(); } });
  const opacity = createRange({ id: 'heat-opacity', label: 'Độ đậm heatmap %', min: 10, max: 100, value: choice.opacity, onInput: (v) => { choice.opacity = v; applyOpacity(); } });
  const goToChange = h('button', { type: 'button', class: 'btn', onClick: () => { if (box) zoom.frame(box); } }, 'Tới vùng thay đổi');
  const zoomBar = h('div', { class: 'row' }, zoom.controls, goToChange);

  function applyOpacity() { heat.canvas.style.opacity = String(choice.opacity / 100); }
  function showMode() {
    heatView.element.hidden = choice.mode !== 'heatmap';
    opacity.hidden = choice.mode !== 'heatmap';
    side.hidden = choice.mode !== 'side';
    slider.hidden = choice.mode !== 'slider';
    zoomBar.hidden = readout.hidden = choice.mode === 'slider';
  }

  const element = h('div', { class: 'panel stack' },
    h('div', { class: 'row between' }, modes.element, opacity), zoomBar, heatView.element, side, slider, readout);
  applyOpacity();
  showMode();

  return {
    element,
    /** Show a new pair; both are drawn at `size`, the size they were compared at. */
    setImages(before, after, size) {
      const picture = (image, className) => h('img', { src: image.url, alt: '', draggable: false, class: className });
      box = null;
      outline.hidden = true;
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
