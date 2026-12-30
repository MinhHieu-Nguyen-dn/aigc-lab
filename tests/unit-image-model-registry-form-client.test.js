/** Image model registry form: what saving an entry writes back. A minimal fake DOM stands in for the browser. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { DEFAULT_CATALOG } from '../src/server/catalog-store.ts';

class FakeNode {
  constructor(tag) { this.tag = tag; this.children = []; this.value = ''; this.checked = false; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute() {}
  addEventListener() {}
  get selectedIndex() { return this.index ?? Math.max(0, this.children.findIndex((o) => o.selected)); }
}

const original = { document: globalThis.document, Node: globalThis.Node };
let createField;
let imageModelType;
beforeAll(async () => {
  globalThis.Node = FakeNode;
  globalThis.document = { createElement: (tag) => new FakeNode(tag), addEventListener() {}, querySelector: () => null, getElementById: () => null };
  ({ createField } = await import('../public/modules/model-registry-form-fields.js'));
  ({ imageModelType } = await import('../public/modules/model-registry-image-type.js'));
});
afterAll(() => {
  for (const [key, value] of Object.entries(original)) if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
});

const find = (node, tag) => (node.tag === tag ? node : node.children?.map((c) => find(c, tag)).find(Boolean));

/** Opens the form on `model`, applies `edit` to the named controls, and returns the saved model. */
function save(model, edit = () => {}) {
  const controls = imageModelType.fields.map((f) => createField(f, model, { providers: [], adding: false }));
  edit((name, tag) => find(controls.find((c) => c.name === name).el, tag));
  const next = structuredClone(model);
  for (const c of controls) {
    const value = c.read();
    if (value === undefined) delete next[c.name]; else next[c.name] = value;
  }
  return next;
}

const model = (key) => DEFAULT_CATALOG.models.find((m) => m.key === key);

describe('image model registry form', () => {
  test('saving an entry unchanged neither drops nor adds settings', () => {
    for (const m of DEFAULT_CATALOG.models) expect(save(m)).toEqual(m);
    const full = { ...model('qwen-image-3.5'), promptExtendMode: 'agent', enableThinking: true, forceRgba: true };
    expect(save(full)).toEqual(full);
    const edit = { ...model('qwen-image-3.5'), consistentEdit: true };
    expect(save(edit)).toEqual(edit);
  });

  test('settings can be turned on and cleared', () => {
    const transparent = save(model('qwen-image-3.5'), (control) => { control('forceRgba', 'input').checked = true; });
    expect(transparent).toEqual({ ...model('qwen-image-3.5'), forceRgba: true });
    const cleared = save(model('qwen-image-3.5-fast'), (control) => {
      control('promptExtendMode', 'select').index = 0;
      control('enableThinking', 'select').index = 0;
    });
    expect(cleared).not.toHaveProperty('promptExtendMode');
    expect(cleared).not.toHaveProperty('enableThinking');
  });

  test('the row shows the settings and the reference image price', () => {
    const row = imageModelType.describe({ ...model('qwen-image-3.5-fast'), forceRgba: true });
    expect(row.chips).toEqual(['Up to 10 reference images', 'Prompt extend: direct', 'Thinking off', 'Transparent output']);
    expect(row.price).toBe('$0.012 per image, $0.024 at 2K, plus $0.008 per reference image');
    expect(imageModelType.describe(model('qwen-image-3.0')).chips).toEqual(['Up to 3 reference images', 'Negative prompt']);
  });
});
