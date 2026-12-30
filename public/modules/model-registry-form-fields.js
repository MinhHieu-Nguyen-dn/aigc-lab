/**
 * Form controls for registry field descriptors. Kinds: text, textarea, number, select (option values
 * may be booleans, or undefined for "not set"), provider, checkbox, choices (checkbox set -> array) and keyed (fixed sub-inputs -> object).
 * `read()` returns the property value, or undefined to leave the property off the model.
 */
import { h } from './dom-helpers.js';

const text = (value) => (value === undefined || value === null ? '' : String(value));

function input(type, value, attrs) {
  return h('input', {
    type, value: text(value), spellcheck: false, autocomplete: 'off',
    min: attrs.min, max: attrs.max, step: type === 'number' ? attrs.step ?? 'any' : undefined,
    required: attrs.required, pattern: attrs.pattern, maxlength: attrs.maxlength, placeholder: attrs.placeholder,
    readonly: attrs.readOnly, class: attrs.mono ? 'mono' : undefined, 'aria-label': attrs.ariaLabel,
  });
}

const parse = (el, type) => {
  const raw = el.value.trim();
  if (raw === '') return undefined;
  return type === 'number' ? Number(raw) : raw;
};

const hint = (field) => (field.hint ? h('span', { class: 'field-note' }, field.hint) : null);

const labelled = (field, control) => h('label', { class: 'field' },
  h('span', { class: 'field-label' }, field.label), control, hint(field));

const group = (field, ...children) => h('fieldset', { class: 'field registry-fieldset' },
  h('legend', { class: 'field-label' }, field.label), ...children, hint(field));

const builders = {
  text(field, value, { adding }) {
    const el = input('text', value, { ...field, readOnly: field.lockedOnEdit && !adding });
    return { el: labelled(field, el), read: () => parse(el, 'text') };
  },
  number(field, value) {
    const el = input('number', value, field);
    return { el: labelled(field, el), read: () => parse(el, 'number') };
  },
  textarea(field, value) {
    const el = h('textarea', { rows: 2, maxlength: field.maxlength, value: text(value) });
    return { el: labelled(field, el), read: () => el.value.trim() || undefined };
  },
  select(field, value) {
    const el = h('select', {}, field.options.map(([id, label]) => h('option', { value: id, selected: id === value }, label)));
    return { el: labelled(field, el), read: () => field.options[el.selectedIndex]?.[0] };
  },
  provider(field, value, { providers }) {
    const options = providers.length ? providers.map((p) => [p.id, p.label]) : [[value, value]];
    return builders.select({ ...field, options }, value);
  },
  checkbox(field, value) {
    const el = h('input', { type: 'checkbox', checked: Boolean(value) });
    return { el: h('label', { class: 'check-field' }, el, h('span', {}, field.label, hint(field))), read: () => el.checked || (field.omitWhenOff ? undefined : false) };
  },
  choices(field, value) {
    const chosen = new Set(Array.isArray(value) ? value : []);
    const boxes = field.options.map((option) => h('input', { type: 'checkbox', value: option, checked: chosen.has(option) }));
    const read = () => boxes.filter((b) => b.checked).map((b) => b.value);
    return {
      el: group(field, h('div', { class: 'registry-choices' },
        boxes.map((box, i) => h('label', { class: 'check-field' }, box, field.options[i])))),
      read,
      problem: () => (read().length ? null : `Choose at least one option under "${field.label}".`),
    };
  },
  keyed(field, value) {
    const current = value ?? {};
    const inputs = field.keys.map(([key, label]) => {
      const el = input(field.input, current[key], { ...field, ariaLabel: `${field.label}: ${label}` });
      return { key, label, el };
    });
    return {
      el: group(field, h('div', { class: `registry-keyed registry-keyed-${field.input}` },
        inputs.map(({ label, el }) => h('label', { class: 'field' }, h('span', { class: 'small muted' }, label), el)))),
      read: () => {
        const entries = inputs.map(({ key, el }) => [key, parse(el, field.input)]).filter(([, v]) => v !== undefined);
        return entries.length || !field.omitWhenEmpty ? Object.fromEntries(entries) : undefined;
      },
    };
  },
};

/** A missing value falls back to the field's `default` (a value, or a function of the model). */
export function createField(field, model, context) {
  const fallback = typeof field.default === 'function' ? field.default(model) : field.default;
  const control = builders[field.kind](field, model[field.name] ?? fallback, context);
  return { ...control, name: field.name };
}
