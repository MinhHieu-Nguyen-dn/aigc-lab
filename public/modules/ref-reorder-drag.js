/**
 * Drag-to-reorder for reference list items (shared by the image and video reference panels).
 * A drag of one item over another shows a before/after marker; dropping calls
 * `onReorder(ids)` with the new id order when it differs from `getIds()`.
 * Internal drags carry "text/x-ref-id", so file drops on the panel are not mistaken for reorders.
 */

/** One per list: tracks the id being dragged between the items' handlers. */
export function createReorderDragState() {
  return { id: null };
}

export function bindReorderDrag(li, refId, { list, drag, getIds, onReorder }) {
  li.addEventListener('dragstart', (e) => {
    drag.id = refId;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-ref-id', refId);
    li.classList.add('dragging');
  });
  li.addEventListener('dragend', () => {
    drag.id = null;
    list.querySelectorAll('.ref-item').forEach((n) => n.classList.remove('dragging', 'drop-before', 'drop-after'));
  });
  li.addEventListener('dragover', (e) => {
    if (!drag.id || drag.id === refId) return;
    e.preventDefault();
    const rect = li.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    li.classList.toggle('drop-after', after);
    li.classList.toggle('drop-before', !after);
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-before', 'drop-after'));
  li.addEventListener('drop', (e) => {
    if (!drag.id) return;
    e.preventDefault();
    e.stopPropagation();
    const after = li.classList.contains('drop-after');
    const moving = drag.id;
    const current = getIds();
    const ids = current.filter((id) => id !== moving);
    const target = ids.indexOf(refId);
    if (target < 0) return;
    ids.splice(after ? target + 1 : target, 0, moving);
    if (ids.join() !== current.join()) onReorder(ids);
  });
}
