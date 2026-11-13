import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../db.js';
import { can, requireAuth, requireRole } from '../auth.js';
import { notFound } from '../errors.js';

export const mastersRouter = Router();
mastersRouter.use(requireAuth);

// ---- Departments
const deptBody = z.object({ code: z.string().min(1), name: z.string().min(1), cost_center: z.string().nullish() });

mastersRouter.get('/departments', async (_req, res) => {
  res.json(await query(`SELECT d.*, (SELECT count(*)::int FROM asset a WHERE a.department_id = d.id AND a.status <> 'disposed') AS asset_count
    FROM department d ORDER BY d.name`));
});
mastersRouter.post('/departments', requireRole(can.manageMasters), async (req, res) => {
  const b = deptBody.parse(req.body);
  res.status(201).json(await one('INSERT INTO department (code, name, cost_center) VALUES ($1,$2,$3) RETURNING *', [b.code, b.name, b.cost_center ?? null]));
});
mastersRouter.put('/departments/:id', requireRole(can.manageMasters), async (req, res) => {
  const b = deptBody.parse(req.body);
  const d = await one('UPDATE department SET code=$2, name=$3, cost_center=$4 WHERE id=$1 RETURNING *', [req.params.id, b.code, b.name, b.cost_center ?? null]);
  if (!d) throw notFound();
  res.json(d);
});

// ---- Locations (tree)
const locBody = z.object({
  parent_id: z.string().uuid().nullish(),
  type: z.enum(['site', 'building', 'floor', 'room', 'yard', 'warehouse', 'other']),
  code: z.string().min(1),
  name: z.string().min(1),
  address: z.string().nullish(),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
});

mastersRouter.get('/locations', async (_req, res) => {
  // path = "Site / Building / Room", for pickers and lists
  res.json(await query(`
    WITH RECURSIVE t AS (
      SELECT id, parent_id, name::text AS path FROM location WHERE parent_id IS NULL
      UNION ALL
      SELECT l.id, l.parent_id, t.path || ' / ' || l.name FROM location l JOIN t ON l.parent_id = t.id
    )
    SELECT l.*, t.path,
      (SELECT count(*)::int FROM asset a WHERE a.location_id = l.id AND a.status <> 'disposed') AS asset_count
    FROM location l JOIN t ON t.id = l.id ORDER BY t.path`));
});
mastersRouter.post('/locations', requireRole(can.manageMasters), async (req, res) => {
  const b = locBody.parse(req.body);
  res.status(201).json(await one(`INSERT INTO location (parent_id, type, code, name, address, latitude, longitude)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [b.parent_id ?? null, b.type, b.code, b.name, b.address ?? null, b.latitude ?? null, b.longitude ?? null]));
});
mastersRouter.put('/locations/:id', requireRole(can.manageMasters), async (req, res) => {
  const b = locBody.parse(req.body);
  if (b.parent_id === req.params.id) throw notFound('A location cannot be its own parent');
  const l = await one(`UPDATE location SET parent_id=$2, type=$3, code=$4, name=$5, address=$6, latitude=$7, longitude=$8
    WHERE id=$1 RETURNING *`, [req.params.id, b.parent_id ?? null, b.type, b.code, b.name, b.address ?? null, b.latitude ?? null, b.longitude ?? null]);
  if (!l) throw notFound();
  res.json(l);
});
