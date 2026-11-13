import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../db.js';
import { can, requireAuth, requireRole } from '../auth.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { toCsv } from '../journals.js';
import {
  addSimulatedDevices, clearGeofenceCache, DEFAULT_TELEMATICS, hashKey, ingest, localTime, newApiKey, simulatorBackfill, simulatorTick,
  sourceForKey, telematicsSettings, trips, utilisation,
} from '../telematics.js';

const uuid = z.string().uuid();
const latlng = z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]);

// ---------------------------------------------------------------- intake (API key, no user sign-in)

/**
 * POST /api/telematics/ingest with header `x-api-key: tk_…` and
 * { "positions": [{ "device_id": "IMEI", "ts": "2026-11-12T10:15:00Z", "lat": 18.52, "lng": 73.85,
 *   "speed_kmh": 42, "heading": 90, "ignition": true, "odometer_km": 84250.5, "engine_hours": 6123.4, "tamper": false }] }
 */
export const ingestRouter = Router();
const positionBody = z.object({
  device_id: z.string().trim().min(1).max(64),
  ts: z.string().datetime({ offset: true }),
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  speed_kmh: z.number().min(0).max(400).optional(), heading: z.number().min(0).max(360).optional(), ignition: z.boolean().optional(),
  odometer_km: z.number().min(0).optional(), engine_hours: z.number().min(0).optional(), tamper: z.boolean().optional(),
});
ingestRouter.post('/telematics/ingest', async (req, res) => {
  const src = await sourceForKey(req.header('x-api-key') ?? undefined);
  if (!src) throw new HttpError(401, 'Unknown or inactive API key');
  const b = z.object({ positions: z.array(positionBody).min(1).max(5000) }).parse(req.body);
  const future = Date.now() + 10 * 60e3;
  const ok = b.positions.filter((p) => new Date(p.ts).getTime() <= future);
  res.json({ ...(await ingest(ok, src.id)), rejected_future: b.positions.length - ok.length });
});

// ---------------------------------------------------------------- signed-in

export const telematicsRouter = Router();
telematicsRouter.use(requireAuth);

/** Latest position and status of every tracked asset, for the live map. */
telematicsRouter.get('/telematics/live', requireRole(can.viewFleet), async (_req, res) => {
  const [assets, alerts] = await Promise.all([
    query(`SELECT t.asset_id, t.ts, t.lat::float, t.lng::float, t.speed_kmh::float, t.heading, t.ignition, t.status, t.odometer_km::float,
        t.engine_hours::float, t.idle_since, a.asset_no, a.name, a.status AS asset_status, c.name AS category_name, l.name AS location_name,
        u.name AS custodian_name, d.device_uid,
        (SELECT array_agg(g.name) FROM geofence g WHERE g.id = ANY(t.inside)) AS inside_names,
        (SELECT count(*)::int FROM telematics_alert x WHERE x.asset_id = t.asset_id AND x.acknowledged_at IS NULL) AS open_alerts
      FROM asset_telemetry t JOIN asset a ON a.id = t.asset_id JOIN asset_category c ON c.id = a.category_id
      LEFT JOIN location l ON l.id = a.location_id LEFT JOIN app_user u ON u.id = a.custodian_id LEFT JOIN gps_device d ON d.id = t.device_id
      WHERE a.status <> 'disposed' ORDER BY a.asset_no`),
    query(`SELECT count(*)::int AS n FROM telematics_alert WHERE acknowledged_at IS NULL`),
  ]);
  const counts = { moving: 0, idle: 0, stopped: 0, offline: 0 } as Record<string, number>;
  for (const a of assets) counts[a.status]++;
  res.json({ assets, counts, open_alerts: alerts[0].n, settings: await telematicsSettings() });
});

/** One asset's track for a local day (or a range), with trips and a summary. */
telematicsRouter.get('/telematics/assets/:id/track', requireRole(can.viewFleet), async (req, res) => {
  const s = await telematicsSettings();
  const day = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : localTime(new Date(), s.timezone).date;
  const a = await one(`SELECT a.id, a.asset_no, a.name FROM asset a WHERE a.id = $1`, [req.params.id]);
  if (!a) throw notFound('Asset not found');
  // the local day in the configured time zone
  const points = await query(`SELECT ts, lat::float, lng::float, speed_kmh::float, ignition, heading FROM gps_position
    WHERE asset_id = $1 AND (ts AT TIME ZONE $3)::date = $2::date ORDER BY ts`, [a.id, day, s.timezone]);
  const days = await query(`SELECT DISTINCT (ts AT TIME ZONE $2)::date::text AS d FROM gps_position WHERE asset_id = $1 AND ts > now() - interval '62 days' ORDER BY d DESC`, [a.id, s.timezone]);
  const alerts = await query(`SELECT id, type, severity, message, ts, lat::float, lng::float FROM telematics_alert
    WHERE asset_id = $1 AND (ts AT TIME ZONE $3)::date = $2::date ORDER BY ts`, [a.id, day, s.timezone]);
  res.json({ asset: a, date: day, points, ...trips(points), alerts, days_with_data: days.map((r) => r.d) });
});

// ---- geofences

const geofenceBody = z.object({
  name: z.string().trim().min(1).max(100),
  shape: z.enum(['polygon', 'circle']),
  polygon: z.array(latlng).min(3).max(500).nullish(),
  center_lat: z.number().min(-90).max(90).nullish(), center_lng: z.number().min(-180).max(180).nullish(),
  radius_m: z.number().int().min(10).max(500000).nullish(),
  location_id: uuid.nullish(),
  alert_on_enter: z.boolean().default(false), alert_on_exit: z.boolean().default(true),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#2a78d6'),
  active: z.boolean().default(true),
  asset_ids: z.array(uuid).max(1000).default([]),
}).superRefine((g, ctx) => {
  if (g.shape === 'polygon' && !g.polygon) ctx.addIssue({ code: 'custom', message: 'Draw at least 3 points', path: ['polygon'] });
  if (g.shape === 'circle' && (g.center_lat == null || g.center_lng == null || !g.radius_m)) ctx.addIssue({ code: 'custom', message: 'Give the centre and radius', path: ['radius_m'] });
});

telematicsRouter.get('/telematics/geofences', requireRole(can.viewFleet), async (_req, res) => {
  res.json(await query(`SELECT g.*, g.center_lat::float, g.center_lng::float, l.name AS location_name,
      COALESCE((SELECT json_agg(json_build_object('id', a.id, 'asset_no', a.asset_no, 'name', a.name)) FROM geofence_asset ga JOIN asset a ON a.id = ga.asset_id WHERE ga.geofence_id = g.id), '[]') AS assets,
      (SELECT count(*)::int FROM asset_telemetry t WHERE g.id = ANY(t.inside)) AS inside_now
    FROM geofence g LEFT JOIN location l ON l.id = g.location_id ORDER BY g.name`));
});

async function saveGeofence(id: string | null, b: z.infer<typeof geofenceBody>, userId: string) {
  const params = [b.name, b.shape, b.shape === 'polygon' ? JSON.stringify(b.polygon) : null, b.shape === 'circle' ? b.center_lat : null,
    b.shape === 'circle' ? b.center_lng : null, b.shape === 'circle' ? b.radius_m : null, b.location_id ?? null, b.alert_on_enter, b.alert_on_exit, b.color, b.active];
  const g = id
    ? await one(`UPDATE geofence SET name=$2, shape=$3, polygon=$4, center_lat=$5, center_lng=$6, radius_m=$7, location_id=$8, alert_on_enter=$9,
        alert_on_exit=$10, color=$11, active=$12 WHERE id=$1 RETURNING *`, [id, ...params])
    : await one(`INSERT INTO geofence (name, shape, polygon, center_lat, center_lng, radius_m, location_id, alert_on_enter, alert_on_exit, color, active, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [...params, userId]);
  if (!g) throw notFound('Geofence not found');
  await query('DELETE FROM geofence_asset WHERE geofence_id = $1', [g.id]);
  for (const a of new Set(b.asset_ids)) await query('INSERT INTO geofence_asset (geofence_id, asset_id) VALUES ($1,$2)', [g.id, a]);
  clearGeofenceCache();
  return g;
}
telematicsRouter.post('/telematics/geofences', requireRole(can.manageFleet), async (req, res) => {
  res.status(201).json(await saveGeofence(null, geofenceBody.parse(req.body), req.user!.id));
});
telematicsRouter.put('/telematics/geofences/:id', requireRole(can.manageFleet), async (req, res) => {
  res.json(await saveGeofence(String(req.params.id), geofenceBody.parse(req.body), req.user!.id));
});
telematicsRouter.delete('/telematics/geofences/:id', requireRole(can.manageFleet), async (req, res) => {
  const g = await one('DELETE FROM geofence WHERE id = $1 RETURNING id', [req.params.id]);
  if (!g) throw notFound('Geofence not found');
  await query('UPDATE asset_telemetry SET inside = array_remove(inside, $1)', [g.id]);
  clearGeofenceCache();
  res.json({ ok: true });
});

// ---- alerts

telematicsRouter.get('/telematics/alerts', requireRole(can.viewFleet), async (req, res) => {
  const q = req.query as Record<string, string>;
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (q.status !== 'all') where.push('x.acknowledged_at IS NULL');
  if (q.type) where.push(`x.type = ANY(${p(q.type.split(','))})`);
  if (q.asset_id) where.push(`x.asset_id = ${p(q.asset_id)}`);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [count] = await query(`SELECT count(*)::int AS total FROM telematics_alert x ${w}`, params);
  const rows = await query(`SELECT x.*, x.lat::float, x.lng::float, a.asset_no, a.name AS asset_name, u.name AS acknowledged_by_name
    FROM telematics_alert x LEFT JOIN asset a ON a.id = x.asset_id LEFT JOIN app_user u ON u.id = x.acknowledged_by ${w}
    ORDER BY x.ts DESC, x.id DESC LIMIT ${Math.min(Number(q.page_size ?? 50) || 50, 500)} OFFSET ${(Math.max(Number(q.page ?? 1) || 1, 1) - 1) * Math.min(Number(q.page_size ?? 50) || 50, 500)}`, params);
  res.json({ ...count, rows });
});
telematicsRouter.post('/telematics/alerts/acknowledge', requireRole(can.viewFleet), async (req, res) => {
  const b = z.object({ ids: z.array(z.coerce.number().int()).max(1000).optional(), all: z.boolean().optional() }).parse(req.body);
  if (!b.all && !b.ids?.length) throw badRequest('Choose alerts');
  const r = await query(`UPDATE telematics_alert SET acknowledged_by = $1, acknowledged_at = now() WHERE acknowledged_at IS NULL
    ${b.all ? '' : 'AND id = ANY($2)'} RETURNING id`, b.all ? [req.user!.id] : [req.user!.id, b.ids]);
  res.json({ acknowledged: r.length });
});

// ---- utilisation

telematicsRouter.get('/telematics/utilisation', requireRole(can.viewFleet), async (req, res) => {
  const s = await telematicsSettings();
  const d = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const today = localTime(new Date(), s.timezone).date;
  const from = d.parse(req.query.from ?? new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10));
  const to = d.parse(req.query.to ?? today);
  if (from > to) throw badRequest('"From" is after "to"');
  // whole local days: from 00:00 on `from` to 00:00 after `to`
  const offset = (await one(`SELECT ($1::date::timestamp AT TIME ZONE $3)::text AS a, (($2::date + 1)::timestamp AT TIME ZONE $3)::text AS b`, [from, to, s.timezone]));
  const u = await utilisation(offset.a, offset.b, s);
  if (req.query.format === 'csv') {
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="utilisation-${from}-${to}.csv"`);
    return res.send('﻿' + toCsv(['Asset no.', 'Name', 'Category', 'Engine hours', 'Moving hours', 'Idle hours', 'Idle %', 'Distance (km)', 'Days used', 'Max speed', 'Utilisation %'],
      u.rows.map((r) => [r.asset_no, r.name, r.category, r.engine_hours, r.moving_hours, r.idle_hours, r.idle_percent, r.distance_km, r.days_used, r.max_speed, r.utilisation_percent])));
  }
  res.json({ from, to, ...u, work_hours: `${s.work_start}–${s.work_end}` });
});

// ---- devices, sources, settings, simulator

telematicsRouter.get('/telematics/devices', requireRole(can.manageFleet), async (_req, res) => {
  res.json(await query(`SELECT d.*, s.name AS source_name, s.kind AS source_kind, a.asset_no, a.name AS asset_name, t.status
    FROM gps_device d LEFT JOIN telematics_source s ON s.id = d.source_id LEFT JOIN asset a ON a.id = d.asset_id
    LEFT JOIN asset_telemetry t ON t.asset_id = d.asset_id ORDER BY d.asset_id IS NULL DESC, d.device_uid`));
});
const deviceBody = z.object({ device_uid: z.string().trim().min(1).max(64), name: z.string().nullish(), asset_id: uuid.nullish(), active: z.boolean().default(true) });
telematicsRouter.post('/telematics/devices', requireRole(can.manageFleet), async (req, res) => {
  const b = deviceBody.parse(req.body);
  res.status(201).json(await one(`INSERT INTO gps_device (device_uid, name, asset_id, active) VALUES ($1,$2,$3,$4) RETURNING *`, [b.device_uid, b.name ?? null, b.asset_id ?? null, b.active]));
});
telematicsRouter.put('/telematics/devices/:id', requireRole(can.manageFleet), async (req, res) => {
  const b = deviceBody.parse(req.body);
  const old = await one('SELECT asset_id FROM gps_device WHERE id = $1', [req.params.id]);
  if (!old) throw notFound('Device not found');
  const d = await one(`UPDATE gps_device SET device_uid=$2, name=$3, asset_id=$4, active=$5 WHERE id=$1 RETURNING *`, [req.params.id, b.device_uid, b.name ?? null, b.asset_id ?? null, b.active]);
  // moved to another asset: the old asset is no longer tracked
  if (old.asset_id && old.asset_id !== b.asset_id) await query('DELETE FROM asset_telemetry WHERE asset_id = $1', [old.asset_id]);
  res.json(d);
});

telematicsRouter.get('/telematics/sources', requireRole(can.manageFleet), async (_req, res) => {
  res.json(await query(`SELECT s.id, s.name, s.kind, s.key_prefix, s.active, s.last_used_at, s.created_at,
    (SELECT count(*)::int FROM gps_device d WHERE d.source_id = s.id) AS devices FROM telematics_source s ORDER BY s.created_at`));
});
/** A new API key for a provider or gateway. The key is returned once; only its hash is stored. */
telematicsRouter.post('/telematics/sources', requireRole(can.manageFleet), async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1).max(100) }).parse(req.body);
  const key = newApiKey();
  const s = await one(`INSERT INTO telematics_source (name, kind, key_hash, key_prefix, created_by) VALUES ($1,'generic',$2,$3,$4) RETURNING id, name`,
    [b.name, hashKey(key), key.slice(0, 7), req.user!.id]);
  res.status(201).json({ ...s, api_key: key });
});
telematicsRouter.put('/telematics/sources/:id', requireRole(can.manageFleet), async (req, res) => {
  const b = z.object({ active: z.boolean() }).parse(req.body);
  const s = await one(`UPDATE telematics_source SET active = $2 WHERE id = $1 AND kind = 'generic' RETURNING id`, [req.params.id, b.active]);
  if (!s) throw notFound('Source not found');
  res.json({ ok: true });
});

telematicsRouter.get('/settings/telematics', requireRole(can.viewFleet), async (_req, res) => res.json(await telematicsSettings()));
telematicsRouter.put('/settings/telematics', requireRole(can.manageFleet), async (req, res) => {
  const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
  const b = z.object({
    overspeed_kmh: z.number().min(5).max(300), idle_minutes: z.number().int().min(1).max(600), offline_minutes: z.number().int().min(5).max(10080),
    work_start: hm, work_end: hm, work_days: z.array(z.number().int().min(1).max(7)).max(7),
    timezone: z.string().refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone'),
    update_meters: z.boolean(), simulator_enabled: z.boolean(),
  }).parse({ ...DEFAULT_TELEMATICS, ...req.body });
  if (b.work_end <= b.work_start) throw badRequest('Working hours end before they start');
  await query(`INSERT INTO app_setting (key, value, updated_by) VALUES ('telematics', $1, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(b), req.user!.id]);
  res.json(b);
});

/** Give assets a simulated tracker, and optionally fill in the last few days of history. */
telematicsRouter.post('/telematics/simulator/devices', requireRole(can.manageFleet), async (req, res) => {
  const b = z.object({ asset_ids: z.array(uuid).min(1).max(100), backfill_days: z.number().int().min(0).max(14).default(0) }).parse(req.body);
  const added = await addSimulatedDevices(b.asset_ids, req.user!.id);
  const stored = b.backfill_days ? await simulatorBackfill(b.backfill_days) : (await simulatorTick()).stored;
  res.status(201).json({ added: added.length, positions: stored });
});
