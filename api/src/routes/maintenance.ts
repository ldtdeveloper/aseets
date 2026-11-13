import { Router, type Request } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { one, pool, query, tx } from '../db.js';
import { can, requireAuth, requireRole } from '../auth.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { resolveTemplate } from '../templates.js';
import { addEvent } from './assets.js';
import { notify } from '../notifications.js';

export const maintenanceRouter = Router();
maintenanceRouter.use(requireAuth);

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const PRIORITY = z.enum(['low', 'medium', 'high', 'critical']);
const WO_TYPE = z.enum(['preventive', 'corrective', 'breakdown', 'inspection', 'calibration']);
/** Work orders that are still being worked on (or waiting to be). */
const UNFINISHED = ['requested', 'open', 'in_progress', 'on_hold'];

type Unit = 'day' | 'week' | 'month' | 'year';

/** For edits: every field optional and no defaults, so leaving a field out keeps what is stored. */
function editable<T extends z.ZodRawShape>(o: z.ZodObject<T>) {
  return z.object(Object.fromEntries(Object.entries(o.shape).map(([k, v]) =>
    [k, (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType)).optional()])));
}

/** Calendar arithmetic on YYYY-MM-DD; months clamp to the last day (31 Jan + 1 month = 28/29 Feb). */
export function addInterval(d: string, n: number, unit: Unit): string {
  const [y, m, day] = d.split('-').map(Number);
  if (unit === 'day' || unit === 'week') {
    return new Date(Date.UTC(y, m - 1, day + n * (unit === 'week' ? 7 : 1))).toISOString().slice(0, 10);
  }
  const months = m - 1 + n * (unit === 'year' ? 12 : 1);
  const y2 = y + Math.floor(months / 12), m2 = ((months % 12) + 12) % 12;
  const last = new Date(Date.UTC(y2, m2 + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y2, m2, Math.min(day, last))).toISOString().slice(0, 10);
}

const today = async (c?: pg.PoolClient) => (c ? (await c.query('SELECT current_date::text AS d')).rows[0].d : (await one('SELECT current_date::text AS d')).d) as string;

function meterValue(asset: any, key: string | null | undefined): number | null {
  if (!key) return null;
  const v = asset.attributes?.[key];
  return typeof v === 'number' ? v : v !== undefined && v !== null && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : null;
}

/** Next due date and meter from the last service (or the start date / current meter for a new plan). */
function nextDue(p: { interval_value?: number | null; interval_unit?: Unit | null; meter_interval?: number | null;
  last_done_date?: string | null; last_done_meter?: number | null; start_date: string }, currentMeter: number | null) {
  return {
    next_due_date: p.interval_value && p.interval_unit ? addInterval(p.last_done_date ?? p.start_date, p.interval_value, p.interval_unit) : null,
    next_due_meter: p.meter_interval ? Number(p.last_done_meter ?? currentMeter ?? 0) + Number(p.meter_interval) : null,
  };
}

async function loadAssetFor(req: Request, id: string, c?: pg.PoolClient) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Asset not found');
  const sql = 'SELECT * FROM asset WHERE id = $1' + (c ? ' FOR UPDATE' : '');
  const a = c ? (await c.query(sql, [id])).rows[0] : await one(sql, [id]);
  if (!a || (req.user!.role === 'employee' && a.custodian_id !== req.user!.id)) throw notFound('Asset not found');
  return a;
}

/**
 * Template fields that count up over the asset's life and can drive a maintenance plan: odometer,
 * engine / running hours, meter readings, cycles. Recognised by key, so admins can add their own
 * (e.g. `press_cycles`, `pump_hours`) in the template builder.
 */
const METER_KEY = /(odometer|hours|meter|reading|cycles|_km$)/;
async function meterFields(categoryId: string) {
  return (await resolveTemplate(categoryId)).fields.filter((f) => (f.type === 'number' || f.type === 'integer') && METER_KEY.test(f.key));
}

// ---------------------------------------------------------------- meter readings

maintenanceRouter.get('/assets/:id/meter-readings', async (req, res) => {
  const a = await loadAssetFor(req, String(req.params.id));
  res.json(await query(`SELECT m.*, u.name AS recorded_by_name FROM meter_reading m LEFT JOIN app_user u ON u.id = m.recorded_by
    WHERE m.asset_id = $1 ORDER BY m.read_at DESC, m.id DESC LIMIT 200`, [a.id]));
});

/** Saves a reading in the history and as the asset's current attribute value. Readings never go backwards. */
export async function recordMeter(c: pg.PoolClient, asset: any, key: string, value: number, actorId: string | null,
  source: 'manual' | 'work_order' | 'import' | 'telematics', notes?: string | null, readAt?: string | null) {
  const field = (await meterFields(asset.category_id)).find((f) => f.key === key);
  if (!field) throw badRequest(`${key} is not a meter of this asset`);
  if (field.type === 'integer' && !Number.isInteger(value)) throw badRequest(`${field.label} must be a whole number`);
  const current = meterValue(asset, key);
  if (current !== null && value < current) throw badRequest(`${field.label} cannot go down (now ${current}${field.unit ? ' ' + field.unit : ''})`);
  await c.query(`INSERT INTO meter_reading (asset_id, meter_key, value, read_at, source, recorded_by, notes)
    VALUES ($1,$2,$3,COALESCE($4::timestamptz, now()),$5,$6,$7)`, [asset.id, key, value, readAt ?? null, source, actorId, notes ?? null]);
  if (current !== value) {
    await c.query(`UPDATE asset SET attributes = attributes || jsonb_build_object($2::text, $3::numeric), updated_at = now() WHERE id = $1`, [asset.id, key, value]);
    asset.attributes = { ...asset.attributes, [key]: value };
    await addEvent(c, asset.id, 'meter_reading', actorId, { meter: field.label, from: current, to: value, unit: field.unit, source });
  }
}

maintenanceRouter.post('/assets/:id/meter-readings', requireRole(can.doMaintenance), async (req, res) => {
  const b = z.object({ meter_key: z.string(), value: z.number().nonnegative(), read_at: z.string().datetime({ offset: true }).nullish(), notes: z.string().nullish() }).parse(req.body);
  await tx(async (c) => {
    const a = await loadAssetFor(req, String(req.params.id), c);
    if (a.status === 'disposed') throw badRequest('A disposed asset cannot be edited');
    await recordMeter(c, a, b.meter_key, b.value, req.user!.id, 'manual', b.notes, b.read_at);
  });
  res.status(201).json({ ok: true });
});

// ---------------------------------------------------------------- maintenance plans

const checklistIn = z.array(z.union([
  z.string().min(1).transform((label) => ({ label, required: false })),
  z.object({ label: z.string().min(1), required: z.boolean().default(false) }),
])).max(100).default([]);

const planBody = z.object({
  name: z.string().min(1).max(200),
  description: z.string().nullish(),
  wo_type: z.enum(['preventive', 'inspection', 'calibration']).default('preventive'),
  priority: PRIORITY.default('medium'),
  interval_value: z.number().int().positive().nullish(),
  interval_unit: z.enum(['day', 'week', 'month', 'year']).nullish(),
  meter_key: z.string().nullish(),
  meter_interval: z.number().positive().nullish(),
  start_date: date.nullish(),
  last_done_date: date.nullish(),
  last_done_meter: z.number().nonnegative().nullish(),
  next_due_date: date.nullish(),
  next_due_meter: z.number().nonnegative().nullish(),
  lead_days: z.number().int().min(0).max(365).default(7),
  meter_lead: z.number().min(0).default(0),
  takes_asset_offline: z.boolean().default(true),
  checklist: checklistIn,
  estimated_hours: z.number().nonnegative().nullish(),
  estimated_cost: z.number().nonnegative().nullish(),
  assigned_to: uuid.nullish(),
  vendor: z.string().nullish(),
  active: z.boolean().default(true),
});
const checkSchedule = (b: { interval_value?: number | null; interval_unit?: string | null; meter_key?: string | null; meter_interval?: number | null }) => {
  if (!!b.interval_value !== !!b.interval_unit) throw badRequest('Give both the interval and its unit (e.g. 3 months)');
  if (!!b.meter_key !== !!b.meter_interval) throw badRequest('Give both the meter and its interval (e.g. every 10,000 km)');
  if (!b.interval_value && !b.meter_key) throw badRequest('Schedule by time, by meter, or both');
};

const PLAN_COLS = `p.*, a.asset_no, a.name AS asset_name, a.status AS asset_status, a.category_id,
  (a.attributes->>p.meter_key)::numeric AS current_meter, u.name AS assigned_to_name,
  (SELECT w.id FROM work_order w WHERE w.plan_id = p.id AND w.status = ANY('{requested,open,in_progress,on_hold}') LIMIT 1) AS open_work_order_id,
  (SELECT w.wo_no FROM work_order w WHERE w.plan_id = p.id AND w.status = ANY('{requested,open,in_progress,on_hold}') LIMIT 1) AS open_work_order_no,
  CASE WHEN NOT p.active THEN 'inactive'
    WHEN p.next_due_date < current_date OR (p.meter_key IS NOT NULL AND (a.attributes->>p.meter_key)::numeric >= p.next_due_meter) THEN 'overdue'
    WHEN p.next_due_date <= current_date + p.lead_days OR (p.meter_key IS NOT NULL AND (a.attributes->>p.meter_key)::numeric >= p.next_due_meter - p.meter_lead) THEN 'due'
    ELSE 'scheduled' END AS due_state`;
const PLAN_JOINS = `FROM maintenance_plan p JOIN asset a ON a.id = p.asset_id LEFT JOIN app_user u ON u.id = p.assigned_to`;

maintenanceRouter.get('/maintenance-plans', async (req, res) => {
  const q = req.query as Record<string, string>;
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (req.user!.role === 'employee') where.push(`a.custodian_id = ${p(req.user!.id)}`);
  if (q.asset_id) where.push(`p.asset_id = ${p(q.asset_id)}`);
  if (q.active !== 'all' && !q.asset_id) where.push('p.active');
  if (q.q) { const s = p(`%${q.q}%`); where.push(`(p.name ILIKE ${s} OR a.asset_no ILIKE ${s} OR a.name ILIKE ${s})`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  let rows = await query(`SELECT ${PLAN_COLS} ${PLAN_JOINS} ${w} ORDER BY p.next_due_date NULLS LAST, a.asset_no, p.name`, params);
  if (q.due_state) rows = rows.filter((r) => q.due_state.split(',').includes(r.due_state));
  res.json(rows);
});

maintenanceRouter.get('/maintenance-plans/:id', async (req, res) => {
  const plan = await one(`SELECT ${PLAN_COLS} ${PLAN_JOINS} WHERE p.id = $1`, [req.params.id]);
  if (!plan) throw notFound('Plan not found');
  await loadAssetFor(req, plan.asset_id);
  const history = await query(`SELECT id, wo_no, status, due_date, completed_at, meter_reading FROM work_order
    WHERE plan_id = $1 ORDER BY created_at DESC LIMIT 50`, [plan.id]);
  res.json({ ...plan, history });
});

/** One plan per asset; give several asset_ids to put the same schedule on a fleet or a set of machines. */
maintenanceRouter.post('/maintenance-plans', requireRole(can.manageMaintenance), async (req, res) => {
  const b = planBody.extend({ asset_ids: z.array(uuid).min(1).max(500) }).parse(req.body);
  checkSchedule(b);
  const created = await tx(async (c) => {
    const start = b.start_date ?? await today(c);
    const out: any[] = [];
    for (const assetId of [...new Set(b.asset_ids)]) {
      const a = await loadAssetFor(req, assetId, c);
      if (['disposed', 'lost'].includes(a.status)) throw badRequest(`${a.asset_no} is ${a.status}`);
      if (b.meter_key && !(await meterFields(a.category_id)).some((f) => f.key === b.meter_key)) throw badRequest(`${a.asset_no} has no meter ${b.meter_key}`);
      const due = nextDue({ ...b, start_date: start }, meterValue(a, b.meter_key));
      const row = (await c.query(`INSERT INTO maintenance_plan (asset_id, name, description, wo_type, priority, interval_value, interval_unit,
          meter_key, meter_interval, start_date, last_done_date, last_done_meter, next_due_date, next_due_meter, lead_days, meter_lead,
          takes_asset_offline, checklist, estimated_hours, estimated_cost, assigned_to, vendor, active, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING *`,
        [a.id, b.name, b.description ?? null, b.wo_type, b.priority, b.interval_value ?? null, b.interval_unit ?? null,
          b.meter_key ?? null, b.meter_interval ?? null, start, b.last_done_date ?? null, b.last_done_meter ?? null,
          b.next_due_date ?? due.next_due_date, b.next_due_meter ?? due.next_due_meter, b.lead_days, b.meter_lead,
          b.takes_asset_offline, JSON.stringify(b.checklist), b.estimated_hours ?? null, b.estimated_cost ?? null,
          b.assigned_to ?? null, b.vendor ?? null, b.active, req.user!.id])).rows[0];
      await addEvent(c, a.id, 'maintenance_plan_added', req.user!.id, { plan: b.name, next_due_date: row.next_due_date, next_due_meter: row.next_due_meter });
      out.push(row);
    }
    return out;
  });
  res.status(201).json(created);
});

maintenanceRouter.put('/maintenance-plans/:id', requireRole(can.manageMaintenance), async (req, res) => {
  const b = editable(planBody).parse(req.body) as Record<string, any>;
  const out = await tx(async (c) => {
    const p = (await c.query('SELECT * FROM maintenance_plan WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!p) throw notFound('Plan not found');
    const a = await loadAssetFor(req, p.asset_id, c);
    const set = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
    const next = { ...p, ...set };
    checkSchedule(next);
    if (next.meter_key && !(await meterFields(a.category_id)).some((f) => f.key === next.meter_key)) throw badRequest(`${a.asset_no} has no meter ${next.meter_key}`);
    // a changed schedule or last service moves the due point, unless one was given explicitly
    const scheduleKeys = ['interval_value', 'interval_unit', 'meter_key', 'meter_interval', 'start_date', 'last_done_date', 'last_done_meter'];
    const same = (x: unknown, y: unknown) => (x === null || x === undefined || x === '' ? null : typeof x === 'number' || typeof y === 'number' ? Number(x) : String(x))
      === (y === null || y === undefined || y === '' ? null : typeof x === 'number' || typeof y === 'number' ? Number(y) : String(y));
    if (scheduleKeys.some((k) => k in set && !same(set[k], p[k]))) {
      const due = nextDue(next, meterValue(a, next.meter_key));
      if (!('next_due_date' in set)) next.next_due_date = due.next_due_date;
      if (!('next_due_meter' in set)) next.next_due_meter = due.next_due_meter;
    }
    return (await c.query(`UPDATE maintenance_plan SET name=$2, description=$3, wo_type=$4, priority=$5, interval_value=$6, interval_unit=$7,
        meter_key=$8, meter_interval=$9, start_date=$10, last_done_date=$11, last_done_meter=$12, next_due_date=$13, next_due_meter=$14,
        lead_days=$15, meter_lead=$16, takes_asset_offline=$17, checklist=$18, estimated_hours=$19, estimated_cost=$20, assigned_to=$21,
        vendor=$22, active=$23, updated_at=now() WHERE id=$1 RETURNING *`,
      [p.id, next.name, next.description, next.wo_type, next.priority, next.interval_value, next.interval_unit, next.meter_key,
        next.meter_interval, next.start_date, next.last_done_date, next.last_done_meter, next.next_due_date, next.next_due_meter,
        next.lead_days, next.meter_lead, next.takes_asset_offline, JSON.stringify(next.checklist), next.estimated_hours,
        next.estimated_cost, next.assigned_to, next.vendor, next.active])).rows[0];
  });
  res.json(out);
});

/**
 * Creates a work order for every active plan that is due: its date is within the lead time, or its meter
 * is within the meter lead of the next service. Plans that already have an unfinished work order are skipped,
 * so this is safe to run at any time and from more than one place.
 */
export async function generateDueWorkOrders(actorId: string | null = null, planId?: string) {
  const due = await query(`SELECT p.*, a.attributes->>p.meter_key AS current_meter FROM maintenance_plan p JOIN asset a ON a.id = p.asset_id
    WHERE p.active AND a.status NOT IN ('disposed','lost') ${planId ? 'AND p.id = $1' : ''}
      AND NOT EXISTS (SELECT 1 FROM work_order w WHERE w.plan_id = p.id AND w.status = ANY('{requested,open,in_progress,on_hold}'))
      AND (p.next_due_date - p.lead_days <= current_date
        OR (p.meter_key IS NOT NULL AND (a.attributes->>p.meter_key)::numeric >= p.next_due_meter - p.meter_lead))`, planId ? [planId] : []);
  const created: { id: string; wo_no: string; asset_id: string }[] = [];
  for (const p of due) {
    const wo = await tx(async (c) => {
      const checklist = (p.checklist as any[]).map((i) => ({ label: i.label, required: !!i.required, done: false }));
      const w = (await c.query(`INSERT INTO work_order (wo_no, asset_id, plan_id, type, title, description, priority, status,
          takes_asset_offline, assigned_to, vendor, due_date, due_meter, meter_key, checklist, created_by)
        VALUES ('WO-' || lpad(nextval('work_order_no_seq')::text, 5, '0'), $1,$2,$3,$4,$5,$6,'open',$7,$8,$9,$10,$11,$12,$13,$14)
        ON CONFLICT (plan_id) WHERE plan_id IS NOT NULL AND status NOT IN ('completed','closed','cancelled') DO NOTHING
        RETURNING id, wo_no, asset_id`,
        [p.asset_id, p.id, p.wo_type, p.name, p.description, p.priority, p.takes_asset_offline, p.assigned_to, p.vendor,
          p.next_due_date, p.next_due_meter, p.meter_key, JSON.stringify(checklist), actorId])).rows[0];
      if (!w) return null;
      await woEvent(c, w.id, 'created', actorId, { source: 'plan', plan: p.name });
      await addEvent(c, p.asset_id, 'work_order_created', actorId, { work_order: w.wo_no, title: p.name, source: 'plan' });
      if (p.assigned_to) {
        await notify(c, { type: 'work_order_assigned', title: `${w.wo_no} assigned to you: ${p.name}`, body: 'Preventive work order from its maintenance plan',
          link: `/work-orders/${w.id}`, users: [p.assigned_to], dedupe: `wo-assigned:${w.id}:${p.assigned_to}` });
      }
      return w;
    });
    if (wo) created.push(wo);
  }
  return created;
}

maintenanceRouter.post('/maintenance-plans/generate', requireRole(can.manageMaintenance), async (req, res) => {
  const created = await generateDueWorkOrders(req.user!.id);
  res.json({ created: created.length, work_orders: created });
});

// ---------------------------------------------------------------- work orders

async function woEvent(c: pg.PoolClient, woId: string, type: string, actorId: string | null, data: object = {}) {
  await c.query('INSERT INTO work_order_event (work_order_id, event_type, actor_id, data) VALUES ($1,$2,$3,$4)', [woId, type, actorId, JSON.stringify(data)]);
}

const COST_SQL = (w: string) => `COALESCE((SELECT sum(hours * rate) FROM work_order_labour WHERE work_order_id = ${w}.id), 0) AS labour_cost,
  COALESCE((SELECT sum(quantity * unit_cost) FROM work_order_part WHERE work_order_id = ${w}.id), 0) AS parts_cost,
  COALESCE((SELECT sum(hours) FROM work_order_labour WHERE work_order_id = ${w}.id), 0) AS labour_hours`;

const WO_COLS = `w.*, a.asset_no, a.name AS asset_name, a.status AS asset_status, a.custodian_id, c.name AS category_name,
  l.name AS location_name, at.name AS assigned_to_name, rq.name AS requested_by_name, p.name AS plan_name,
  (w.due_date < current_date AND w.status = ANY('{requested,open,in_progress,on_hold}')) AS overdue, ${COST_SQL('w')}`;
const WO_JOINS = `FROM work_order w JOIN asset a ON a.id = w.asset_id JOIN asset_category c ON c.id = a.category_id
  LEFT JOIN location l ON l.id = a.location_id LEFT JOIN app_user at ON at.id = w.assigned_to
  LEFT JOIN app_user rq ON rq.id = w.requested_by LEFT JOIN maintenance_plan p ON p.id = w.plan_id`;

/** Employees see work orders they raised or on assets they hold. */
function woScope(req: Request, where: string[], p: (v: unknown) => string) {
  if (req.user!.role === 'employee') {
    const me = p(req.user!.id);
    where.push(`(w.requested_by = ${me} OR a.custodian_id = ${me})`);
  }
}

maintenanceRouter.get('/work-orders', async (req, res) => {
  const q = req.query as Record<string, string>;
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  woScope(req, where, p);
  if (q.status === 'unfinished') where.push(`w.status = ANY('{requested,open,in_progress,on_hold}')`);
  else if (q.status) where.push(`w.status = ANY(${p(q.status.split(','))})`);
  if (q.type) where.push(`w.type = ANY(${p(q.type.split(','))})`);
  if (q.priority) where.push(`w.priority = ANY(${p(q.priority.split(','))})`);
  if (q.asset_id) where.push(`w.asset_id = ${p(q.asset_id)}`);
  if (q.plan_id) where.push(`w.plan_id = ${p(q.plan_id)}`);
  if (q.assigned_to === 'me') where.push(`w.assigned_to = ${p(req.user!.id)}`);
  else if (q.assigned_to === 'none') where.push('w.assigned_to IS NULL');
  else if (q.assigned_to) where.push(`w.assigned_to = ${p(q.assigned_to)}`);
  if (q.overdue === 'true') where.push(`w.due_date < current_date AND w.status = ANY('{requested,open,in_progress,on_hold}')`);
  if (q.q) { const s = p(`%${q.q}%`); where.push(`(w.wo_no ILIKE ${s} OR w.title ILIKE ${s} OR a.asset_no ILIKE ${s} OR a.name ILIKE ${s})`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const pageSize = Math.min(Number(q.page_size ?? 25) || 25, 500);
  const page = Math.max(Number(q.page ?? 1) || 1, 1);
  const [count] = await query(`SELECT count(*)::int AS total ${WO_JOINS} ${w}`, params);
  // unfinished first, most urgent first; finished ones newest first
  const rows = await query(`SELECT ${WO_COLS} ${WO_JOINS} ${w}
    ORDER BY (w.status = ANY('{requested,open,in_progress,on_hold}')) DESC,
      CASE WHEN w.status = ANY('{requested,open,in_progress,on_hold}') THEN array_position('{critical,high,medium,low}'::text[], w.priority) END,
      CASE WHEN w.status = ANY('{requested,open,in_progress,on_hold}') THEN w.due_date END NULLS LAST,
      w.created_at DESC
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params);
  res.json({ ...count, page, page_size: pageSize, rows });
});

async function loadWo(req: Request, id: string, c?: pg.PoolClient) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Work order not found');
  const w = c ? (await c.query('SELECT * FROM work_order WHERE id = $1 FOR UPDATE', [id])).rows[0] : await one('SELECT * FROM work_order WHERE id = $1', [id]);
  if (!w) throw notFound('Work order not found');
  if (req.user!.role === 'employee') {
    const a = await one('SELECT custodian_id FROM asset WHERE id = $1', [w.asset_id]);
    if (w.requested_by !== req.user!.id && a?.custodian_id !== req.user!.id) throw notFound('Work order not found');
  }
  return w;
}

maintenanceRouter.get('/work-orders/:id', async (req, res) => {
  const w = await loadWo(req, String(req.params.id));
  const [detail, labour, parts, events, meters] = await Promise.all([
    one(`SELECT ${WO_COLS}, a.attributes AS asset_attributes, a.category_id ${WO_JOINS} WHERE w.id = $1`, [w.id]),
    query(`SELECT l.*, u.name AS user_name FROM work_order_labour l LEFT JOIN app_user u ON u.id = l.user_id
      WHERE l.work_order_id = $1 ORDER BY l.work_date, l.created_at`, [w.id]),
    query('SELECT * FROM work_order_part WHERE work_order_id = $1 ORDER BY created_at', [w.id]),
    query(`SELECT e.*, u.name AS actor_name FROM work_order_event e LEFT JOIN app_user u ON u.id = e.actor_id
      WHERE e.work_order_id = $1 ORDER BY e.at DESC, e.id DESC`, [w.id]),
    (async () => (await meterFields((await one('SELECT category_id FROM asset WHERE id = $1', [w.asset_id])).category_id)))(),
  ]);
  const total = Number(detail.labour_cost) + Number(detail.parts_cost) + Number(detail.external_cost);
  res.json({ ...detail, total_cost: total, labour, parts, events, meter_fields: meters });
});

const woBody = z.object({
  asset_id: uuid,
  type: WO_TYPE.default('corrective'),
  title: z.string().min(1).max(200),
  description: z.string().nullish(),
  priority: PRIORITY.default('medium'),
  assigned_to: uuid.nullish(),
  vendor: z.string().nullish(),
  due_date: date.nullish(),
  takes_asset_offline: z.boolean().default(true),
  checklist: checklistIn,
  external_cost: z.number().nonnegative().default(0),
});

/**
 * Maintenance staff create work orders that are ready to work on. Everyone else raises a request
 * that a maintenance manager accepts (or rejects); employees only for assets they hold.
 */
maintenanceRouter.post('/work-orders', requireRole(can.requestMaintenance), async (req, res) => {
  const b = woBody.parse(req.body);
  const manager = can.manageMaintenance.includes(req.user!.role);
  const created = await tx(async (c) => {
    const a = await loadAssetFor(req, b.asset_id, c);
    if (a.status === 'disposed') throw badRequest('This asset has been disposed');
    const checklist = b.checklist.map((i) => ({ ...i, done: false }));
    const w = (await c.query(`INSERT INTO work_order (wo_no, asset_id, type, title, description, priority, status, takes_asset_offline,
        requested_by, assigned_to, vendor, due_date, checklist, external_cost, created_by)
      VALUES ('WO-' || lpad(nextval('work_order_no_seq')::text, 5, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$8) RETURNING *`,
      [a.id, b.type, b.title, b.description ?? null, b.priority, manager ? 'open' : 'requested', b.takes_asset_offline,
        req.user!.id, manager ? b.assigned_to ?? null : null, manager ? b.vendor ?? null : null, b.due_date ?? null,
        JSON.stringify(manager ? checklist : []), manager ? b.external_cost : 0])).rows[0];
    await woEvent(c, w.id, manager ? 'created' : 'requested', req.user!.id, { title: w.title });
    await addEvent(c, a.id, manager ? 'work_order_created' : 'maintenance_requested', req.user!.id, { work_order: w.wo_no, title: w.title, priority: w.priority });
    if (manager && w.assigned_to) {
      await notify(c, { type: 'work_order_assigned', title: `${w.wo_no} assigned to you: ${w.title}`, body: `${a.asset_no} ${a.name} · ${w.priority} priority`,
        link: `/work-orders/${w.id}`, users: [w.assigned_to], except: req.user!.id, dedupe: `wo-assigned:${w.id}:${w.assigned_to}` });
    }
    if (!manager) {
      await notify(c, { type: 'maintenance_requested', severity: w.priority === 'critical' || w.priority === 'high' ? 'warning' : 'info',
        title: `Maintenance request ${w.wo_no}: ${w.title}`, body: `${a.asset_no} ${a.name} · raised by ${req.user!.name}`,
        link: `/work-orders/${w.id}`, roles: ['maintenance_manager'], except: req.user!.id, dedupe: `request:${w.id}` });
    }
    return w;
  });
  res.status(201).json(created);
});

maintenanceRouter.put('/work-orders/:id', requireRole(can.manageMaintenance), async (req, res) => {
  const b = editable(woBody.omit({ asset_id: true })).parse(req.body) as Record<string, any>;
  const out = await tx(async (c) => {
    const w = await loadWo(req, String(req.params.id), c);
    if (['closed', 'cancelled'].includes(w.status)) throw badRequest(`A ${w.status} work order cannot be edited`);
    const set = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
    if (set.checklist) {
      // keep results already recorded against items that are still there
      set.checklist = (set.checklist as any[]).map((i) => ({ ...(w.checklist.find((o: any) => o.label === i.label) ?? { done: false }), ...i }));
    }
    const next = { ...w, ...set };
    const changes = Object.keys(set).filter((k) => JSON.stringify(w[k]) !== JSON.stringify(next[k]));
    const u = (await c.query(`UPDATE work_order SET type=$2, title=$3, description=$4, priority=$5, assigned_to=$6, vendor=$7, due_date=$8,
        takes_asset_offline=$9, checklist=$10, external_cost=$11, updated_at=now() WHERE id=$1 RETURNING *`,
      [w.id, next.type, next.title, next.description, next.priority, next.assigned_to, next.vendor, next.due_date,
        next.takes_asset_offline, JSON.stringify(next.checklist), next.external_cost])).rows[0];
    if (changes.includes('assigned_to')) {
      const who = next.assigned_to ? (await c.query('SELECT name FROM app_user WHERE id = $1', [next.assigned_to])).rows[0]?.name : null;
      await woEvent(c, w.id, 'assigned', req.user!.id, { to: who ?? 'nobody' });
      if (next.assigned_to) {
        await notify(c, { type: 'work_order_assigned', title: `${w.wo_no} assigned to you: ${next.title}`, link: `/work-orders/${w.id}`,
          users: [next.assigned_to], except: req.user!.id, dedupe: `wo-assigned:${w.id}:${next.assigned_to}` });
      }
    }
    const rest = changes.filter((k) => k !== 'assigned_to');
    if (rest.length) await woEvent(c, w.id, 'updated', req.user!.id, { fields: rest.join(', ') });
    return u;
  });
  res.json(out);
});

/** Technicians work only on orders assigned to them; an unassigned one becomes theirs when they start it. */
function assertCanWork(req: Request, w: any) {
  if (!can.doMaintenance.includes(req.user!.role)) throw forbidden();
  if (req.user!.role === 'technician' && w.assigned_to && w.assigned_to !== req.user!.id) {
    throw badRequest('This work order is assigned to someone else');
  }
}

/** Puts the asset under maintenance when work starts, remembering where to put it back. */
async function takeOffline(c: pg.PoolClient, w: any, actorId: string) {
  if (!w.takes_asset_offline || w.asset_status_before) return;
  const a = (await c.query('SELECT * FROM asset WHERE id = $1 FOR UPDATE', [w.asset_id])).rows[0];
  if (!['available', 'in_use'].includes(a.status)) return;
  await c.query(`UPDATE asset SET status = 'under_maintenance', updated_at = now() WHERE id = $1`, [a.id]);
  await c.query('UPDATE work_order SET asset_status_before = $2 WHERE id = $1', [w.id, a.status]);
  w.asset_status_before = a.status;
  await addEvent(c, a.id, 'maintenance_started', actorId, { from: a.status, to: 'under_maintenance', work_order: w.wo_no });
}

/** Back to service once no other work order is holding the asset. */
async function bringBack(c: pg.PoolClient, w: any, actorId: string) {
  if (!w.asset_status_before) return;
  const a = (await c.query('SELECT * FROM asset WHERE id = $1 FOR UPDATE', [w.asset_id])).rows[0];
  await c.query('UPDATE work_order SET asset_status_before = NULL WHERE id = $1', [w.id]);
  if (a.status !== 'under_maintenance') return;
  const others = (await c.query(`SELECT 1 FROM work_order WHERE asset_id = $1 AND id <> $2 AND asset_status_before IS NOT NULL
    AND status IN ('in_progress','on_hold')`, [a.id, w.id])).rowCount;
  if (others) return;
  const to = a.custodian_id ? 'in_use' : 'available';
  await c.query('UPDATE asset SET status = $2, updated_at = now() WHERE id = $1', [a.id, to]);
  await addEvent(c, a.id, 'maintenance_completed', actorId, { from: 'under_maintenance', to, work_order: w.wo_no });
}

const ACTIONS = {
  accept:   { from: ['requested'], to: 'open', manage: true },
  start:    { from: ['open'], to: 'in_progress', manage: false },
  hold:     { from: ['in_progress'], to: 'on_hold', manage: false },
  resume:   { from: ['on_hold'], to: 'in_progress', manage: false },
  complete: { from: ['in_progress', 'on_hold'], to: 'completed', manage: false },
  close:    { from: ['completed'], to: 'closed', manage: true },
  reopen:   { from: ['completed'], to: 'in_progress', manage: true },
  cancel:   { from: ['requested', 'open', 'in_progress', 'on_hold'], to: 'cancelled', manage: true },
} as const;

const actionBody = z.object({
  notes: z.string().nullish(),
  reason: z.string().nullish(),
  assigned_to: uuid.nullish(),
  resolution: z.string().nullish(),
  failure_cause: z.string().nullish(),
  meter_reading: z.number().nonnegative().nullish(),
  meter_key: z.string().nullish(),
  downtime_hours: z.number().nonnegative().nullish(),
});

maintenanceRouter.post('/work-orders/:id/:action', async (req, res, next) => {
  const name = String(req.params.action);
  if (!(name in ACTIONS)) return next();
  const act = ACTIONS[name as keyof typeof ACTIONS];
  const b = actionBody.parse(req.body ?? {});
  if (act.manage ? !can.manageMaintenance.includes(req.user!.role) : !can.doMaintenance.includes(req.user!.role)) throw forbidden();
  const out = await tx(async (c) => {
    const w = await loadWo(req, String(req.params.id), c);
    if (!(act.from as readonly string[]).includes(w.status)) {
      throw badRequest(`Cannot ${name} a work order that is ${w.status.replace('_', ' ')}`);
    }
    if (!act.manage) assertCanWork(req, w);
    const me = req.user!.id;
    const data: Record<string, unknown> = { from: w.status, to: act.to };
    if (b.notes) data.notes = b.notes;

    if (name === 'accept' && b.assigned_to) {
      await c.query('UPDATE work_order SET assigned_to = $2 WHERE id = $1', [w.id, b.assigned_to]);
      await notify(c, { type: 'work_order_assigned', title: `${w.wo_no} assigned to you: ${w.title}`, link: `/work-orders/${w.id}`,
        users: [b.assigned_to], except: me, dedupe: `wo-assigned:${w.id}:${b.assigned_to}` });
    }
    if (name === 'start') {
      if (!w.assigned_to) await c.query('UPDATE work_order SET assigned_to = $2 WHERE id = $1', [w.id, me]);
      await c.query('UPDATE work_order SET started_at = COALESCE(started_at, now()) WHERE id = $1', [w.id]);
      await takeOffline(c, w, me);
    }
    if (name === 'complete') {
      const missing = (w.checklist as any[]).filter((i) => i.required && !i.done).map((i) => i.label);
      if (missing.length) throw badRequest(`Finish the required checklist items first: ${missing.join(', ')}`);
      if (!b.resolution?.trim()) throw badRequest('Describe the work done');
      const a = (await c.query('SELECT * FROM asset WHERE id = $1 FOR UPDATE', [w.asset_id])).rows[0];
      const meterKey = b.meter_key ?? w.meter_key;
      if (b.meter_reading !== undefined && b.meter_reading !== null) {
        if (!meterKey) throw badRequest('Choose which meter the reading is for');
        await recordMeter(c, a, meterKey, b.meter_reading, me, 'work_order', `Work order ${w.wo_no}`);
      }
      const downtime = b.downtime_hours ?? (w.asset_status_before && w.started_at
        ? Math.round(((Date.now() - new Date(w.started_at).getTime()) / 36e5) * 100) / 100 : null);
      await c.query(`UPDATE work_order SET completed_at = now(), resolution = $2, failure_cause = COALESCE($3, failure_cause),
          meter_key = $4, meter_reading = $5, downtime_hours = $6 WHERE id = $1`,
        [w.id, b.resolution, b.failure_cause ?? null, meterKey ?? null, meterValue(a, meterKey), downtime]);
      await bringBack(c, w, me);
      if (w.plan_id) {
        // the plan's next service is counted from this one
        const p = (await c.query('SELECT * FROM maintenance_plan WHERE id = $1 FOR UPDATE', [w.plan_id])).rows[0];
        const doneOn = await today(c);
        const doneMeter = meterValue(a, p.meter_key);
        const due = nextDue({ ...p, last_done_date: doneOn, last_done_meter: doneMeter }, doneMeter);
        await c.query(`UPDATE maintenance_plan SET last_done_date = $2, last_done_meter = $3, next_due_date = $4, next_due_meter = $5,
          updated_at = now() WHERE id = $1`, [p.id, doneOn, doneMeter, due.next_due_date, due.next_due_meter]);
        data.next_due_date = due.next_due_date;
        if (due.next_due_meter !== null) data.next_due_meter = due.next_due_meter;
      }
      await addEvent(c, w.asset_id, 'work_order_completed', me, { work_order: w.wo_no, title: w.title, resolution: b.resolution });
      await notify(c, { type: 'work_order_completed', title: `${w.wo_no} is done: ${w.title}`, body: b.resolution, link: `/work-orders/${w.id}`,
        users: [w.requested_by], except: me, dedupe: `wo-done:${w.id}:${Date.now()}` });
      data.resolution = b.resolution;
    }
    if (name === 'reopen') {
      await c.query('UPDATE work_order SET completed_at = NULL WHERE id = $1', [w.id]);
      await takeOffline(c, w, me);
    }
    if (name === 'close') await c.query('UPDATE work_order SET closed_at = now() WHERE id = $1', [w.id]);
    if (name === 'cancel') {
      if (!b.reason?.trim()) throw badRequest('Give a reason for cancelling');
      data.reason = b.reason;
      await bringBack(c, w, me);
      if (w.status === 'requested') {
        await addEvent(c, w.asset_id, 'maintenance_request_rejected', me, { work_order: w.wo_no, reason: b.reason });
        await notify(c, { type: 'request_rejected', title: `Request ${w.wo_no} was not accepted`, body: b.reason, link: `/work-orders/${w.id}`,
          users: [w.requested_by], except: me, dedupe: `request-rejected:${w.id}` });
      }
    }
    await c.query('UPDATE work_order SET status = $2, updated_at = now() WHERE id = $1', [w.id, act.to]);
    await woEvent(c, w.id, name === 'accept' ? 'accepted' : name, me, data);
    return (await c.query('SELECT * FROM work_order WHERE id = $1', [w.id])).rows[0];
  });
  res.json(out);
});

/** Work that is being recorded: not before it is accepted, not after it is closed or cancelled. */
async function loadWorkable(req: Request, c: pg.PoolClient) {
  const w = await loadWo(req, String(req.params.id), c);
  if (!['open', 'in_progress', 'on_hold', 'completed'].includes(w.status)) throw badRequest(`This work order is ${w.status}`);
  assertCanWork(req, w);
  return w;
}

maintenanceRouter.put('/work-orders/:id/checklist', requireRole(can.doMaintenance), async (req, res) => {
  const b = z.object({ items: z.array(z.object({ done: z.boolean(), note: z.string().nullish() })) }).parse(req.body);
  const out = await tx(async (c) => {
    const w = await loadWorkable(req, c);
    if (w.status === 'completed') throw badRequest('Reopen the work order to change its checklist');
    if (b.items.length !== w.checklist.length) throw badRequest('The checklist has changed; reload and try again');
    const now = new Date().toISOString();
    const items = (w.checklist as any[]).map((i, k) => {
      const r = b.items[k];
      const changed = r.done !== !!i.done;
      return { ...i, done: r.done, note: r.note ?? undefined, ...(changed ? { done_by: r.done ? req.user!.name : undefined, done_at: r.done ? now : undefined } : {}) };
    });
    await c.query('UPDATE work_order SET checklist = $2, updated_at = now() WHERE id = $1', [w.id, JSON.stringify(items)]);
    return items;
  });
  res.json(out);
});

maintenanceRouter.post('/work-orders/:id/labour', requireRole(can.doMaintenance), async (req, res) => {
  const b = z.object({
    user_id: uuid.nullish(), worker_name: z.string().nullish(), work_date: date.nullish(),
    hours: z.number().positive().max(24 * 31), rate: z.number().nonnegative().default(0), notes: z.string().nullish(),
  }).refine((x) => x.user_id || x.worker_name, 'Choose a person or type a name').parse(req.body);
  const row = await tx(async (c) => {
    const w = await loadWorkable(req, c);
    const r = (await c.query(`INSERT INTO work_order_labour (work_order_id, user_id, worker_name, work_date, hours, rate, notes, created_by)
      VALUES ($1,$2,$3,COALESCE($4::date, current_date),$5,$6,$7,$8) RETURNING *`,
      [w.id, b.user_id ?? null, b.worker_name ?? null, b.work_date ?? null, b.hours, b.rate, b.notes ?? null, req.user!.id])).rows[0];
    await woEvent(c, w.id, 'labour_added', req.user!.id, { hours: b.hours, rate: b.rate });
    return r;
  });
  res.status(201).json(row);
});

maintenanceRouter.post('/work-orders/:id/parts', requireRole(can.doMaintenance), async (req, res) => {
  const b = z.object({
    part_no: z.string().nullish(), description: z.string().min(1), quantity: z.number().positive(),
    unit: z.string().nullish(), unit_cost: z.number().nonnegative().default(0),
  }).parse(req.body);
  const row = await tx(async (c) => {
    const w = await loadWorkable(req, c);
    const r = (await c.query(`INSERT INTO work_order_part (work_order_id, part_no, description, quantity, unit, unit_cost, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [w.id, b.part_no ?? null, b.description, b.quantity, b.unit ?? null, b.unit_cost, req.user!.id])).rows[0];
    await woEvent(c, w.id, 'part_added', req.user!.id, { part: b.description, quantity: b.quantity, unit_cost: b.unit_cost });
    return r;
  });
  res.status(201).json(row);
});

maintenanceRouter.delete('/work-orders/:id/:kind/:lineId', requireRole(can.doMaintenance), async (req, res, next) => {
  const table = ({ labour: 'work_order_labour', parts: 'work_order_part' } as Record<string, string>)[String(req.params.kind)];
  if (!table) return next();
  await tx(async (c) => {
    const w = await loadWorkable(req, c);
    if (w.status === 'completed') throw badRequest('Reopen the work order to change it');
    const gone = (await c.query(`DELETE FROM ${table} WHERE id = $1 AND work_order_id = $2 RETURNING *`, [req.params.lineId, w.id])).rows[0];
    if (!gone) throw notFound('Line not found');
    await woEvent(c, w.id, req.params.kind === 'labour' ? 'labour_removed' : 'part_removed', req.user!.id,
      req.params.kind === 'labour' ? { hours: Number(gone.hours) } : { part: gone.description });
  });
  res.json({ ok: true });
});

maintenanceRouter.post('/work-orders/:id/comments', async (req, res) => {
  const b = z.object({ text: z.string().trim().min(1).max(4000) }).parse(req.body);
  if (req.user!.role === 'auditor') throw forbidden();
  const w = await loadWo(req, String(req.params.id));
  const c = await pool.connect();
  try { await woEvent(c, w.id, 'comment', req.user!.id, { text: b.text }); } finally { c.release(); }
  res.status(201).json({ ok: true });
});

// ---------------------------------------------------------------- per-asset summary

maintenanceRouter.get('/assets/:id/maintenance', async (req, res) => {
  const a = await loadAssetFor(req, String(req.params.id));
  const [plans, workOrders, [totals], meters] = await Promise.all([
    query(`SELECT ${PLAN_COLS} ${PLAN_JOINS} WHERE p.asset_id = $1 ORDER BY p.active DESC, p.next_due_date NULLS LAST`, [a.id]),
    query(`SELECT ${WO_COLS} ${WO_JOINS} WHERE w.asset_id = $1 ORDER BY w.created_at DESC LIMIT 100`, [a.id]),
    query(`SELECT count(*)::int AS work_orders,
        COALESCE(sum(x.labour_cost + x.parts_cost + x.external_cost) FILTER (WHERE x.status IN ('completed','closed')), 0) AS cost_total,
        COALESCE(sum(x.labour_cost + x.parts_cost + x.external_cost) FILTER (WHERE x.status IN ('completed','closed')
          AND x.completed_at > now() - interval '12 months'), 0) AS cost_12m,
        COALESCE(sum(x.downtime_hours), 0) AS downtime_hours,
        count(*) FILTER (WHERE x.type = 'breakdown')::int AS breakdowns
      FROM (SELECT w.status, w.type, w.completed_at, w.downtime_hours, w.external_cost, ${COST_SQL('w')} FROM work_order w
        WHERE w.asset_id = $1 AND w.status <> 'cancelled') x`, [a.id]),
    meterFields(a.category_id),
  ]);
  res.json({ plans, work_orders: workOrders, totals, meter_fields: meters.map((f) => ({ ...f, current: meterValue(a, f.key) })) });
});
