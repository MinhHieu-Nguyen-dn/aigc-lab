/**
 * Zoomable image viewports. All viewports made from one group show the same spot at the same
 * zoom: drag to pan, Ctrl / Cmd + wheel (or pinch) or the buttons to zoom, arrow keys, + - and 0
 * from the keyboard. Layers (images, canvases) are stacked and stretched over the image area.
 */
import { h, button } from './dom-helpers.js';
import { clampView, frameArea, placeImage, zoomAt } from './zoom-view-state.js';

const STEP = 1.6;

/** @param {{onHover?: (pixel: {x: number, y: number}|null) => void}} opts */
export function createZoomGroup({ onHover } = {}) {
  const viewports = new Set();
  let view = { zoom: 1, cx: 0.5, cy: 0.5 };
  const level = h('span', { class: 'small muted imgcheck-zoom-level' });
  const lead = () => [...viewports].find((v) => v.usable());

  function setView(next) {
    view = next;
    for (const v of viewports) v.place();
  }
  function zoomCentre(factor) {
    const v = lead();
    if (v) setView(zoomAt(view, factor, v.box().width / 2, v.box().height / 2, v.box(), v.size()));
  }
  const reset = () => setView({ zoom: 1, cx: 0.5, cy: 0.5 });

  const controls = h('div', { class: 'row', role: 'group', 'aria-label': 'Zoom' },
    button('−', () => zoomCentre(1 / STEP), { title: 'Thu nhỏ (-)' }),
    button('+', () => zoomCentre(STEP), { title: 'Phóng to (+)' }),
    button('Vừa khung', reset, { title: 'Hiện toàn ảnh (0)' }), level,
    h('span', { class: 'small muted' }, 'Kéo để di chuyển, Ctrl/Cmd + cuộn để zoom'));

  function createViewport({ label, tag }) {
    const area = h('div', { class: 'imgcheck-area' });
    const element = h('div', { class: 'imgcheck-viewport', tabindex: '0', role: 'group', 'aria-label': label }, area,
      tag ? h('span', { class: 'tl-compare-tag imgcheck-tag', 'aria-hidden': 'true' }, tag) : null);
    let size = { width: 1, height: 1 };
    let drag = null;

    const viewport = {
      element,
      area,
      size: () => size,
      box: () => ({ width: element.clientWidth, height: element.clientHeight }),
      usable: () => element.clientWidth > 0 && element.clientHeight > 0,
      /** Replace the layers; `imageSize` is the pixel size they are all stretched to. */
      setLayers(layers, imageSize) {
        size = imageSize;
        area.replaceChildren(...layers);
        viewport.place();
      },
      place() {
        if (!viewport.usable()) return;
        view = clampView(view, viewport.box(), size);
        const p = placeImage(view, viewport.box(), size);
        Object.assign(area.style, { left: `${p.left}px`, top: `${p.top}px`, width: `${p.width}px`, height: `${p.height}px` });
        area.classList.toggle('imgcheck-pixelated', p.scale >= 2);
        if (lead() === viewport) level.textContent = `${Math.round(p.scale * 100)}%`;
      },
    };

    const local = (e) => {
      const rect = element.getBoundingClientRect();
      return { x: e.clientX - rect.left - element.clientLeft, y: e.clientY - rect.top - element.clientTop };
    };
    element.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return; // a plain wheel keeps scrolling the page
      e.preventDefault();
      const { x, y } = local(e);
      setView(zoomAt(view, Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 100), x, y, viewport.box(), size));
    }, { passive: false });
    element.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY };
      element.setPointerCapture(e.pointerId);
    });
    element.addEventListener('pointermove', (e) => {
      if (drag) {
        const p = placeImage(view, viewport.box(), size);
        const moved = { ...view, cx: view.cx - (e.clientX - drag.x) / p.width, cy: view.cy - (e.clientY - drag.y) / p.height };
        drag = { x: e.clientX, y: e.clientY };
        setView(clampView(moved, viewport.box(), size));
      }
      if (!onHover) return;
      const p = placeImage(view, viewport.box(), size);
      const at = local(e);
      const pixel = { x: Math.floor((at.x - p.left) / p.scale), y: Math.floor((at.y - p.top) / p.scale) };
      onHover(pixel.x >= 0 && pixel.y >= 0 && pixel.x < size.width && pixel.y < size.height ? pixel : null);
    });
    for (const end of ['pointerup', 'pointercancel']) element.addEventListener(end, () => { drag = null; });
    element.addEventListener('pointerleave', () => onHover?.(null));
    element.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const pan = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (pan) {
        const p = placeImage(view, viewport.box(), size);
        setView(clampView({ ...view, cx: view.cx + (pan[0] * 60) / p.width, cy: view.cy + (pan[1] * 60) / p.height }, viewport.box(), size));
      } else if (e.key === '+' || e.key === '=') zoomCentre(STEP);
      else if (e.key === '-') zoomCentre(1 / STEP);
      else if (e.key === '0') reset();
      else return;
      e.preventDefault();
    });

    viewports.add(viewport);
    resize.observe(element);
    return viewport;
  }

  const resize = new ResizeObserver(() => { for (const v of viewports) v.place(); });
  return {
    controls,
    createViewport,
    reset,
    frame(area) { const v = lead(); if (v) setView(frameArea(area, v.box(), v.size())); },
    dispose() { resize.disconnect(); viewports.clear(); },
  };
}
