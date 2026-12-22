import type { CustomFieldConfig, NewWorklog } from '@shared/domain'

type Values = Record<string, string | boolean>

export const emptyFields = (fields: CustomFieldConfig[]): Values =>
  Object.fromEntries(fields.map((f) => [f.key, f.type === 'boolean' ? false : '']))

/** Custom field values as Tempo takes them. Booleans always go out; empty strings would clear nothing, so skip them. */
export const toAttributes = (fields: CustomFieldConfig[], values: Values): NewWorklog['attributes'] =>
  fields
    .map((f) => ({ key: f.key, value: values[f.key] ?? (f.type === 'boolean' ? false : '') }))
    .filter((a) => typeof a.value === 'boolean' || a.value !== '')
