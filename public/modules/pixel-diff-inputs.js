/**
 * Inputs of the pixel diff tool: the two image boxes, the choice of a task reference as "before",
 * and the question which size to compare at when the two images differ.
 */
import { h, clear, button } from './dom-helpers.js';
import { checkSources } from './image-check-sources.js';
import { createImageSlot } from './image-slot-loader.js';

const sizeText = ({ width, height }) => `${width}×${height}`;

/**
 * @param {{worker: object, onChange: () => void}} opts `onChange` runs when an image or the chosen
 *   size changes. `sizeOf()` is 'before' | 'after', or null while the user still has to choose.
 */
export function createPixelDiffInputs({ worker, onChange }) {
  let chosenSize = null;
  const changed = () => { chosenSize = null; renderReferences(); renderSizes(); onChange(); };
  const before = createImageSlot({ slot: 'before', label: 'Ảnh trước', worker, onChange: changed });
  const after = createImageSlot({ slot: 'after', label: 'Ảnh sau', worker, onChange: changed });
  const referenceHost = h('div', {});
  const sizeHost = h('div', { 'aria-live': 'polite' });

  function renderReferences() {
    clear(referenceHost);
    const { references } = checkSources;
    if (!references.length) return;
    referenceHost.append(h('div', { class: 'field' },
      h('span', { class: 'field-label' }, 'Dùng ảnh reference của task làm ảnh trước'),
      h('div', { class: 'row' }, references.map((ref) => h('button', {
        type: 'button', class: 'imgcheck-reference', title: ref.name, 'aria-label': `Reference ${ref.name}`,
        'aria-pressed': String(checkSources.before === ref), onClick: () => void before.set(ref),
      }, h('img', { src: ref.url, alt: '' }))))));
  }

  const sizesDiffer = () => {
    const [a, b] = [before.image(), after.image()];
    return Boolean(a && b && (a.width !== b.width || a.height !== b.height));
  };

  function renderSizes() {
    clear(sizeHost);
    if (!sizesDiffer()) return;
    const [a, b] = [before.image(), after.image()];
    const pick = (size) => { chosenSize = size; renderSizes(); onChange(); };
    const stretched = Math.abs((a.width / a.height) / (b.width / b.height) - 1) > 0.01;
    const option = (size, text) => {
      const btn = button(text, () => pick(size));
      btn.setAttribute('aria-pressed', String(chosenSize === size));
      btn.classList.toggle('primary', chosenSize === size);
      return btn;
    };
    sizeHost.append(h('div', { class: 'panel stack imgcheck-verdict imgcheck-warn' },
      h('strong', {}, 'Hai ảnh khác kích thước'),
      h('p', {}, `Trước ${sizeText(a)}, sau ${sizeText(b)}. ${chosenSize
        ? `Đang so ở ${sizeText(chosenSize === 'before' ? a : b)}: ảnh ${chosenSize === 'before' ? 'sau' : 'trước'} đã được co giãn. Việc co giãn tự tạo ra khác biệt, nhất là ở các cạnh, nên số liệu bên dưới có thể cao hơn thay đổi thật.`
        : 'Chọn cách đưa về cùng kích thước để so.'}`),
      stretched ? h('p', { class: 'small' }, 'Hai ảnh cũng khác tỉ lệ khung hình, nên co giãn sẽ làm méo ảnh và các vùng khó khớp nhau.') : null,
      h('div', { class: 'row' }, option('after', `Co giãn ảnh trước về ${sizeText(b)}`), option('before', `Co giãn ảnh sau về ${sizeText(a)}`))));
  }

  return {
    element: h('div', { class: 'stack' }, before.element, referenceHost, after.element, sizeHost),
    start() { void before.set(checkSources.before); void after.set(checkSources.after); },
    images: () => (before.image() && after.image() ? { before: before.image(), after: after.image() } : null),
    after: () => after.image(),
    hasBefore: () => before.usable(),
    sizeOf: () => (sizesDiffer() ? chosenSize : 'after'),
    dispose() { before.dispose(); after.dispose(); },
  };
}
