import { Router } from 'express';
import { z } from 'zod';
import { one, query, tx } from '../db.js';
import { can, requireAuth, requireRole } from '../auth.js';
import { badRequest, notFound } from '../errors.js';
import { fieldList, resolveTemplate, toJsonSchema } from '../templates.js';

export const categoriesRouter = Router();
categoriesRouter.use(requireAuth);

const catBody = z.object({
  parent_id: z.string().uuid().nullish(),
  code: z.string().regex(/^[A-Z0-9_-]{2,20}$/, 'Use 2-20 capital letters, digits, - or _'),
  name: z.string().min(1),
  description: z.string().nullish(),
  number_prefix: z.string().regex(/^[A-Z0-9-]{1,10}$/, 'Use up to 10 capital letters, digits or -'),
  depreciation_method: z.enum(['straight_line', 'wdv', 'units_of_production', 'none']),
  useful_life_months: z.number().int().positive().nullish(),
  salvage_percent: z.number().min(0).max(100).default(5),
  tracking_mode: z.enum(['none', 'gps', 'meter', 'it', 'license', 'property']),
  active: z.boolean().default(true),
});

categoriesRouter.get('/categories', async (_req, res) => {
  const rows = await query(`
    SELECT c.*, p.name AS parent_name,
      (SELECT max(version) FROM attribute_template t WHERE t.category_id = c.id) AS template_version,
      (SELECT jsonb_array_length(fields) FROM attribute_template t WHERE t.category_id = c.id ORDER BY version DESC LIMIT 1) AS field_count,
      (SELECT count(*)::int FROM asset a WHERE a.category_id = c.id AND a.status <> 'disposed') AS asset_count
    FROM asset_category c LEFT JOIN asset_category p ON p.id = c.parent_id
    ORDER BY COALESCE(p.name, c.name), c.parent_id NULLS FIRST, c.name`);
  res.json(rows);
});

categoriesRouter.get('/categories/:id', async (req, res) => {
  const c = await one('SELECT c.*, p.name AS parent_name FROM asset_category c LEFT JOIN asset_category p ON p.id = c.parent_id WHERE c.id = $1', [req.params.id]);
  if (!c) throw notFound('Category not found');
  const tpl = await resolveTemplate(c.id);
  const versions = await query('SELECT version, created_at, jsonb_array_length(fields) AS field_count FROM attribute_template WHERE category_id = $1 ORDER BY version DESC', [c.id]);
  res.json({ ...c, template: tpl, json_schema: toJsonSchema(tpl.fields), versions });
});

categoriesRouter.post('/categories', requireRole(can.manageConfig), async (req, res) => {
  const b = catBody.parse(req.body);
  const fields = fieldList.parse(req.body.fields ?? []);
  const created = await tx(async (c) => {
    const cat = (await c.query(`INSERT INTO asset_category (parent_id, code, name, description, number_prefix, depreciation_method,
        useful_life_months, salvage_percent, tracking_mode, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [b.parent_id ?? null, b.code, b.name, b.description ?? null, b.number_prefix, b.depreciation_method,
        b.useful_life_months ?? null, b.salvage_percent, b.tracking_mode, b.active])).rows[0];
    await c.query('INSERT INTO attribute_template (category_id, version, fields, created_by) VALUES ($1, 1, $2, $3)',
      [cat.id, JSON.stringify(fields), req.user!.id]);
    return cat;
  });
  res.status(201).json(created);
});

categoriesRouter.put('/categories/:id', requireRole(can.manageConfig), async (req, res) => {
  const b = catBody.parse(req.body);
  if (b.parent_id === req.params.id) throw badRequest('A category cannot be its own parent');
  const cat = await one(`UPDATE asset_category SET parent_id=$2, code=$3, name=$4, description=$5, number_prefix=$6,
      depreciation_method=$7, useful_life_months=$8, salvage_percent=$9, tracking_mode=$10, active=$11 WHERE id=$1 RETURNING *`,
    [req.params.id, b.parent_id ?? null, b.code, b.name, b.description ?? null, b.number_prefix, b.depreciation_method,
      b.useful_life_months ?? null, b.salvage_percent, b.tracking_mode, b.active]);
  if (!cat) throw notFound('Category not found');
  res.json(cat);
});

/**
 * Save a new template version. Existing assets keep the version they were created with;
 * new and edited assets are validated against the latest one.
 */
categoriesRouter.post('/categories/:id/template', requireRole(can.manageConfig), async (req, res) => {
  const fields = fieldList.parse(req.body.fields);
  const cat = await one('SELECT id FROM asset_category WHERE id = $1', [req.params.id]);
  if (!cat) throw notFound('Category not found');
  const t = await one(`INSERT INTO attribute_template (category_id, version, fields, created_by)
    VALUES ($1, COALESCE((SELECT max(version) FROM attribute_template WHERE category_id = $1), 0) + 1, $2, $3)
    RETURNING version`, [cat.id, JSON.stringify(fields), req.user!.id]);
  res.status(201).json(t);
});
