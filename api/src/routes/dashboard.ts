import { Router } from 'express';
import { query } from '../db.js';
import { can, requireAuth } from '../auth.js';
import type { FieldSpec } from '../templates.js';
import { financeSettings, loadDepAssets, stateAt } from '../depreciation.js';

export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

dashboardRouter.get('/dashboard', async (req, res) => {
  const days = Math.min(Number(req.query.days ?? 30) || 30, 365);
  const mine = req.user!.role === 'employee';
  const scope = mine ? `AND a.custodian_id = '${req.user!.id.replace(/[^0-9a-f-]/g, '')}'` : '';

  const [totals, byStatus, byCategory, byLocation, recent] = await Promise.all([
    query(`SELECT count(*)::int AS count, COALESCE(sum(cost),0) AS cost FROM asset a WHERE status <> 'disposed' ${scope}`),
    query(`SELECT status, count(*)::int AS count FROM asset a WHERE true ${scope} GROUP BY status ORDER BY count DESC`),
    query(`SELECT COALESCE(p.id, c.id) AS id, COALESCE(p.name, c.name) AS name, count(a.id)::int AS count, COALESCE(sum(a.cost),0) AS cost
      FROM asset_category c LEFT JOIN asset_category p ON p.id = c.parent_id
      LEFT JOIN asset a ON a.category_id = c.id AND a.status <> 'disposed' ${scope}
      GROUP BY 1, 2 ORDER BY cost DESC, name`),
    query(`SELECT l.id, l.name, count(*)::int AS count FROM asset a JOIN location l ON l.id = a.location_id
      WHERE a.status <> 'disposed' ${scope} GROUP BY l.id, l.name ORDER BY count DESC LIMIT 8`),
    query(`SELECT e.id, e.event_type, e.at, a.id AS asset_id, a.asset_no, a.name, u.name AS actor_name
      FROM asset_event e JOIN asset a ON a.id = e.asset_id LEFT JOIN app_user u ON u.id = e.actor_id
      WHERE true ${scope} ORDER BY e.at DESC, e.id DESC LIMIT 15`),
  ]);

  // Expiring soon: template date fields flagged `expiry`, warranties, and document expiries.
  const templates = await query<{ category_id: string; fields: FieldSpec[] }>(`SELECT DISTINCT ON (category_id) category_id, fields
    FROM attribute_template ORDER BY category_id, version DESC`);
  const keys = new Map<string, string>();
  for (const t of templates) for (const f of t.fields) if (f.expiry) keys.set(f.key, f.label);
  const expiring: any[] = [];
  if (keys.size) {
    expiring.push(...await query(`SELECT a.id AS asset_id, a.asset_no, a.name, k.key, (a.attributes->>k.key)::date AS due
      FROM asset a CROSS JOIN unnest($1::text[]) AS k(key)
      WHERE a.status <> 'disposed' ${scope} AND a.attributes ? k.key AND a.attributes->>k.key ~ '^\\d{4}-\\d{2}-\\d{2}$'
        AND (a.attributes->>k.key)::date <= current_date + $2::int`, [[...keys.keys()], days]));
    for (const e of expiring) e.what = keys.get(e.key);
  }
  expiring.push(...(await query(`SELECT a.id AS asset_id, a.asset_no, a.name, a.warranty_expiry AS due FROM asset a
    WHERE a.status <> 'disposed' ${scope} AND a.warranty_expiry BETWEEN current_date - 30 AND current_date + $1::int`, [days]))
    .map((r) => ({ ...r, what: 'Warranty' })));
  expiring.push(...(await query(`SELECT a.id AS asset_id, a.asset_no, a.name, d.expiry_date AS due, d.doc_type FROM document d
    JOIN asset a ON a.id = d.asset_id WHERE a.status <> 'disposed' ${scope} AND d.expiry_date <= current_date + $1::int`, [days]))
    .map((r) => ({ ...r, what: `Document: ${r.doc_type.replace('_', ' ')}` })));
  // Preventive maintenance coming up, by date or by meter (a meter that has reached its service point is due today).
  expiring.push(...(await query(`SELECT a.id AS asset_id, a.asset_no, a.name, p.id AS plan_id, p.name AS plan_name,
      CASE WHEN p.meter_key IS NOT NULL AND (a.attributes->>p.meter_key)::numeric >= p.next_due_meter - p.meter_lead
        THEN LEAST(COALESCE(p.next_due_date, current_date), current_date) ELSE p.next_due_date END AS due
    FROM maintenance_plan p JOIN asset a ON a.id = p.asset_id
    WHERE p.active AND a.status NOT IN ('disposed','lost') ${scope}
      AND (p.next_due_date <= current_date + $1::int
        OR (p.meter_key IS NOT NULL AND (a.attributes->>p.meter_key)::numeric >= p.next_due_meter - p.meter_lead))`, [days]))
    .map((r) => ({ ...r, what: `Service: ${r.plan_name}` })));
  expiring.sort((x, y) => String(x.due).localeCompare(String(y.due)));

  const woScope = mine ? `AND (a.custodian_id = '${req.user!.id.replace(/[^0-9a-f-]/g, '')}' OR w.requested_by = '${req.user!.id.replace(/[^0-9a-f-]/g, '')}')` : '';
  const [maintenance] = await query(`SELECT
      count(*) FILTER (WHERE w.status = 'requested')::int AS requested,
      count(*) FILTER (WHERE w.status IN ('open','in_progress','on_hold'))::int AS open,
      count(*) FILTER (WHERE w.status = 'in_progress')::int AS in_progress,
      count(*) FILTER (WHERE w.due_date < current_date AND w.status IN ('requested','open','in_progress','on_hold'))::int AS overdue,
      count(*) FILTER (WHERE w.assigned_to = $1 AND w.status IN ('open','in_progress','on_hold'))::int AS mine,
      count(*) FILTER (WHERE w.status IN ('completed','closed') AND w.completed_at > now() - interval '30 days')::int AS completed_30d
    FROM work_order w JOIN asset a ON a.id = w.asset_id WHERE true ${woScope}`, [req.user!.id]);

  // Last 12 months, for the charts: cost of finished work and work orders raised vs finished, per month.
  const [monthly, byType] = await Promise.all([
    query(`WITH m AS (SELECT generate_series(date_trunc('month', current_date) - interval '11 months', date_trunc('month', current_date), interval '1 month')::date AS month),
      w AS (SELECT w.*, COALESCE((SELECT sum(hours * rate) FROM work_order_labour WHERE work_order_id = w.id), 0) AS labour,
          COALESCE((SELECT sum(quantity * unit_cost) FROM work_order_part WHERE work_order_id = w.id), 0) AS parts
        FROM work_order w JOIN asset a ON a.id = w.asset_id WHERE w.status <> 'cancelled' ${woScope})
      SELECT to_char(m.month, 'YYYY-MM') AS month,
        COALESCE(sum(w.labour) FILTER (WHERE date_trunc('month', w.completed_at)::date = m.month), 0) AS labour,
        COALESCE(sum(w.parts) FILTER (WHERE date_trunc('month', w.completed_at)::date = m.month), 0) AS parts,
        COALESCE(sum(w.external_cost) FILTER (WHERE date_trunc('month', w.completed_at)::date = m.month), 0) AS vendor,
        count(w.id) FILTER (WHERE date_trunc('month', w.created_at)::date = m.month)::int AS raised,
        count(w.id) FILTER (WHERE date_trunc('month', w.completed_at)::date = m.month)::int AS finished
      FROM m LEFT JOIN w ON date_trunc('month', w.created_at)::date = m.month OR date_trunc('month', w.completed_at)::date = m.month
      GROUP BY m.month ORDER BY m.month`),
    query(`SELECT w.type, count(*)::int AS count FROM work_order w JOIN asset a ON a.id = w.asset_id
      WHERE w.status <> 'cancelled' AND w.created_at > now() - interval '12 months' ${woScope} GROUP BY w.type ORDER BY count DESC`),
  ]);

  // net book value today, company book (not shown to employees)
  if (!mine) {
    const fs = await financeSettings();
    const today = new Date().toISOString().slice(0, 10);
    totals[0].net_book_value = (await loadDepAssets(`a.status <> 'disposed' AND a.cost > 0`)).reduce((n, a) => n + stateAt(a, today, fs).book, 0);
  }

  // fleet now (GPS), for those who may see the map
  let fleet = null;
  if (can.viewFleet.includes(req.user!.role)) {
    const pos = await query(`SELECT t.asset_id, a.asset_no, a.name, t.status, t.lat::float, t.lng::float, t.speed_kmh::float, t.ts
      FROM asset_telemetry t JOIN asset a ON a.id = t.asset_id WHERE a.status <> 'disposed'`);
    const counts: Record<string, number> = { moving: 0, idle: 0, stopped: 0, offline: 0 };
    for (const p of pos) counts[p.status]++;
    const [al] = await query(`SELECT count(*)::int AS n FROM telematics_alert WHERE acknowledged_at IS NULL`);
    if (pos.length || al.n) fleet = { counts, open_alerts: al.n, positions: pos };
  }

  res.json({ totals: totals[0], fleet, by_status: byStatus, by_category: byCategory, by_location: byLocation, recent, expiring, maintenance,
    monthly, wo_by_type: byType, days });
});
