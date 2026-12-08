/** Field descriptors every model type starts with. */
export const identityFields = [
  { name: 'label', kind: 'text', label: 'Display name', required: true, maxlength: 200 },
  {
    name: 'key', kind: 'text', label: 'Key', required: true, mono: true, lockedOnEdit: true,
    pattern: '[A-Za-z0-9._\\-]{1,64}',
    hint: 'Saved with tasks and runs, so it cannot change later. Letters, digits, dot, underscore, hyphen.',
  },
  { name: 'provider', kind: 'provider', label: 'Provider' },
];

/** Price as shown in rows: no float noise, at least two decimals. */
export const usd = (value) => `$${Number(value).toFixed(4).replace(/(\.\d{2}\d*?)0+$/, '$1')}`;

export const keyedBy = (values) => values.map((v) => [v, v]);
