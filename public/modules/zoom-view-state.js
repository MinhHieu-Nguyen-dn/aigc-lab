/**
 * Zoom and position of an image view (pure). Several viewports can share one state, which is what
 * keeps them in step. Zoom 1 fits the whole image; the centre is in image fractions (0 to 1).
 */

/** Largest magnification: screen pixels per image pixel. */
export const MAX_PIXEL_SCALE = 40;

export const fitScale = (box, image) => Math.min(box.width / image.width, box.height / image.height);

/** Position and size of the image inside the viewport, in screen pixels. */
export function placeImage(view, box, image) {
  const scale = fitScale(box, image) * view.zoom;
  const width = image.width * scale;
  const height = image.height * scale;
  return { scale, width, height, left: box.width / 2 - view.cx * width, top: box.height / 2 - view.cy * height };
}

/** Keep the zoom in range and the centre so that the image never leaves the viewport. */
export function clampView({ zoom, cx, cy }, box, image) {
  const maxZoom = Math.max(1, MAX_PIXEL_SCALE / fitScale(box, image));
  const z = Math.min(maxZoom, Math.max(1, zoom));
  const { width, height } = placeImage({ zoom: z, cx: 0, cy: 0 }, box, image);
  const centre = (value, visible) => (visible >= 1 ? 0.5 : Math.min(1 - visible / 2, Math.max(visible / 2, value)));
  return { zoom: z, cx: centre(cx, box.width / width), cy: centre(cy, box.height / height) };
}

/** Zoom by `factor` while the image point under (x, y) stays where it is on screen. */
export function zoomAt(view, factor, x, y, box, image) {
  const before = placeImage(view, box, image);
  const fx = (x - before.left) / before.width;
  const fy = (y - before.top) / before.height;
  const zoom = clampView({ ...view, zoom: view.zoom * factor }, box, image).zoom;
  const after = placeImage({ zoom, cx: 0, cy: 0 }, box, image);
  return clampView({ zoom, cx: fx - (x - box.width / 2) / after.width, cy: fy - (y - box.height / 2) / after.height }, box, image);
}

/** View that frames `area` ({ x, y, width, height } in image pixels) with some margin. */
export function frameArea(area, box, image) {
  const wanted = Math.min(box.width / (area.width * 1.4), box.height / (area.height * 1.4), MAX_PIXEL_SCALE / 2);
  return clampView({
    zoom: wanted / fitScale(box, image),
    cx: (area.x + area.width / 2) / image.width,
    cy: (area.y + area.height / 2) / image.height,
  }, box, image);
}
