import Ajv, { type ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';
import { z } from 'zod';
import { query } from './db.js';
import { badRequest } from './errors.js';

export const FIELD_TYPES = [
  'text', 'textarea', 'number', 'integer', 'date', 'boolean', 'select', 'multiselect',
  'email', 'url', 'gps_point', 'geo_polygon',
] as const;

/** One field in a category's attribute template, as an admin defines it in the form builder. */
export const fieldSpec = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'lowercase letters, digits and _ only, starting with a letter'),
  label: z.string().min(1),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().optional(),
  unit: z.string().optional(),
  options: z.array(z.string()).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  /** Date fields flagged as expiry show up in the "expiring soon" dashboard. */
  expiry: z.boolean().optional(),
  /** Shown as a filter in the asset list. */
  searchable: z.boolean().optional(),
  help: z.string().optional(),
  group: z.string().optional(),
}).superRefine((f, ctx) => {
  if ((f.type === 'select' || f.type === 'multiselect') && !f.options?.length) {
    ctx.addIssue({ code: 'custom', message: `Field "${f.key}" needs options`, path: ['options'] });
  }
  if (f.expiry && f.type !== 'date') {
    ctx.addIssue({ code: 'custom', message: `Only date fields can be expiry fields ("${f.key}")`, path: ['expiry'] });
  }
});
export type FieldSpec = z.infer<typeof fieldSpec>;

export const fieldList = z.array(fieldSpec).superRefine((fields, ctx) => {
  const seen = new Set<string>();
  fields.forEach((f, i) => {
    if (seen.has(f.key)) ctx.addIssue({ code: 'custom', message: `Duplicate field key "${f.key}"`, path: [i, 'key'] });
    seen.add(f.key);
  });
});

function fieldSchema(f: FieldSpec): Record<string, unknown> {
  switch (f.type) {
    case 'text': case 'textarea': return { type: 'string' };
    case 'email': return { type: 'string', format: 'email' };
    case 'url': return { type: 'string', format: 'uri' };
    case 'date': return { type: 'string', format: 'date' };
    case 'boolean': return { type: 'boolean' };
    case 'number': case 'integer': {
      const s: Record<string, unknown> = { type: f.type };
      if (f.min !== undefined) s.minimum = f.min;
      if (f.max !== undefined) s.maximum = f.max;
      return s;
    }
    case 'select': return { type: 'string', enum: f.options };
    case 'multiselect': return { type: 'array', items: { type: 'string', enum: f.options }, uniqueItems: true };
    case 'gps_point': return {
      type: 'object', required: ['lat', 'lng'], additionalProperties: false,
      properties: { lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 } },
    };
    case 'geo_polygon': return {
      type: 'array', minItems: 3,
      items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } },
    };
  }
}

/** Template fields → JSON Schema, which is what is actually validated on every write. */
export function toJsonSchema(fields: FieldSpec[]) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(fields.map((f) => [f.key, { ...fieldSchema(f), title: f.label }])),
    required: fields.filter((f) => f.required).map((f) => f.key),
  };
}

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);

/** Drop empty values so an optional field left blank does not fail validation. */
export function clean(attrs: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    out[k] = v;
  }
  return out;
}

export function validateAttributes(fields: FieldSpec[], attrs: Record<string, unknown>) {
  const data = clean(attrs);
  const validate = ajv.compile(toJsonSchema(fields));
  if (!validate(data)) {
    const byKey = new Map(fields.map((f) => [f.key, f.label]));
    const details = (validate.errors ?? []).map((e: ErrorObject) => {
      const key = e.instancePath.split('/')[1] ?? (e.params as any).missingProperty ?? (e.params as any).additionalProperty;
      const label = byKey.get(key) ?? key;
      if (e.keyword === 'required') return { field: key, message: `${label} is required` };
      if (e.keyword === 'additionalProperties') return { field: key, message: `"${key}" is not a field of this category` };
      return { field: key, message: `${label} ${e.message}` };
    });
    throw badRequest('Some fields are invalid', details);
  }
  return data;
}

/** Turn text values (from a CSV import) into the types the template expects. */
export function coerce(fields: FieldSpec[], raw: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = raw[f.key];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') { out[f.key] = v; continue; }
    const s = v.trim();
    switch (f.type) {
      case 'number': case 'integer': out[f.key] = Number(s); break;
      case 'boolean': out[f.key] = ['true', 'yes', 'y', '1'].includes(s.toLowerCase()); break;
      case 'multiselect': out[f.key] = s.split(/[;|]/).map((x) => x.trim()).filter(Boolean); break;
      case 'gps_point': {
        const [lat, lng] = s.split(',').map(Number);
        out[f.key] = { lat, lng };
        break;
      }
      case 'geo_polygon': try { out[f.key] = JSON.parse(s); } catch { out[f.key] = s; } break;
      default: out[f.key] = s;
    }
  }
  return out;
}

export interface ResolvedTemplate {
  categoryId: string;
  version: number;
  /** Inherited fields from parent categories first, then this category's own. */
  fields: (FieldSpec & { inheritedFrom?: string })[];
  ownFields: FieldSpec[];
}

/** Latest template for a category, merged with its ancestors' latest templates. */
export async function resolveTemplate(categoryId: string): Promise<ResolvedTemplate> {
  const chain = await query<{ id: string; name: string; depth: number }>(`
    WITH RECURSIVE up AS (
      SELECT id, parent_id, name, 0 AS depth FROM asset_category WHERE id = $1
      UNION ALL
      SELECT c.id, c.parent_id, c.name, up.depth + 1 FROM asset_category c JOIN up ON c.id = up.parent_id
    ) SELECT id, name, depth FROM up ORDER BY depth DESC`, [categoryId]);
  if (!chain.length) throw badRequest('Unknown category');
  const latest = await query<{ category_id: string; version: number; fields: FieldSpec[] }>(`
    SELECT DISTINCT ON (category_id) category_id, version, fields FROM attribute_template
    WHERE category_id = ANY($1) ORDER BY category_id, version DESC`, [chain.map((c) => c.id)]);
  const byCat = new Map(latest.map((t) => [t.category_id, t]));
  const fields: ResolvedTemplate['fields'] = [];
  const seen = new Set<string>();
  for (const c of chain) {
    for (const f of byCat.get(c.id)?.fields ?? []) {
      if (seen.has(f.key)) continue;
      seen.add(f.key);
      fields.push(c.id === categoryId ? f : { ...f, inheritedFrom: c.name });
    }
  }
  const own = byCat.get(categoryId);
  return { categoryId, version: own?.version ?? 0, fields, ownFields: own?.fields ?? [] };
}
