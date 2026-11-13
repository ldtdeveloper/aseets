/**
 * GPS / telematics: positions in from any provider (or the built-in simulator), latest state per asset,
 * alerts (overspeed, idling, geofence, out of hours, offline, tamper), odometer and engine hours fed
 * into the asset's meters, trips and utilisation.
 */
import crypto from 'node:crypto';
import type pg from 'pg';
import { one, pool, query } from './db.js';
import { recordMeter } from './routes/maintenance.js';
import { resolveTemplate } from './templates.js';
import { notify } from './notifications.js';

export interface TelematicsSettings {
  overspeed_kmh: number;
  idle_minutes: number;
  offline_minutes: number;
  work_start: string;          // "07:00", local time
  work_end: string;            // "20:00"
  work_days: number[];         // 1 = Monday … 7 = Sunday
  timezone: string;
  update_meters: boolean;
  simulator_enabled: boolean;
}
export const DEFAULT_TELEMATICS: TelematicsSettings = {
  overspeed_kmh: 80, idle_minutes: 15, offline_minutes: 30, work_start: '07:00', work_end: '20:00',
  work_days: [1, 2, 3, 4, 5, 6], timezone: 'Asia/Kolkata', update_meters: true, simulator_enabled: false,
};
export async function telematicsSettings(): Promise<TelematicsSettings> {
  return { ...DEFAULT_TELEMATICS, ...((await one(`SELECT value FROM app_setting WHERE key = 'telematics'`))?.value ?? {}) };
}

export interface Position {
  device_id: string; ts: string; lat: number; lng: number; speed_kmh?: number; heading?: number; ignition?: boolean;
  odometer_km?: number; engine_hours?: number; tamper?: boolean;
}

// ---------------------------------------------------------------- geometry and time

export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number) {
  const r = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLng - aLng) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function inPolygon(lat: number, lng: number, poly: [number, number][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function insideGeofence(g: any, lat: number, lng: number) {
  return g.shape === 'circle'
    ? distanceKm(lat, lng, Number(g.center_lat), Number(g.center_lng)) * 1000 <= Number(g.radius_m)
    : inPolygon(lat, lng, g.polygon);
}

/** Local weekday (1 = Monday), "HH:MM" and date in the configured time zone. */
export function localTime(ts: string | Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1;
  return { day, hm: `${p.hour}:${p.minute}`, date: `${p.year}-${p.month}-${p.day}` };
}
export const withinWorkHours = (ts: string | Date, s: TelematicsSettings) => {
  const t = localTime(ts, s.timezone);
  return s.work_days.includes(t.day) && t.hm >= s.work_start && t.hm < s.work_end;
};

const statusOf = (speed: number, ignition: boolean | null | undefined) => (speed > 3 ? 'moving' : ignition ? 'idle' : 'stopped');

// ---------------------------------------------------------------- intake

export const hashKey = (k: string) => crypto.createHash('sha256').update(k).digest('hex');
export function newApiKey() { return `tk_${crypto.randomBytes(24).toString('base64url')}`; }

/** The source an ingest API key belongs to, or null. */
export async function sourceForKey(key: string | undefined) {
  if (!key) return null;
  const s = await one(`SELECT * FROM telematics_source WHERE key_hash = $1 AND active`, [hashKey(key)]);
  if (s) await query('UPDATE telematics_source SET last_used_at = now() WHERE id = $1', [s.id]);
  return s ?? null;
}

async function alert(c: pg.PoolClient, a: { asset_id: string | null; device_id: string; type: string; severity?: string; message: string; ts: string; lat?: number; lng?: number; data?: object }) {
  const row = (await c.query(`INSERT INTO telematics_alert (asset_id, device_id, type, severity, message, ts, lat, lng, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [a.asset_id, a.device_id, a.type, a.severity ?? 'warning', a.message, a.ts, a.lat ?? null, a.lng ?? null, JSON.stringify(a.data ?? {})])).rows[0];
  await notify(c, { type: 'gps_alert', severity: (a.severity ?? 'warning') as any, title: a.message,
    link: a.asset_id ? `/fleet/history/${a.asset_id}?date=${String(a.ts).slice(0, 10)}` : '/fleet/alerts', roles: ['fleet_manager'], dedupe: `gps:${row.id}` });
}

let geofenceCache: { at: number; rows: any[] } | null = null;
export const clearGeofenceCache = () => { geofenceCache = null; };
async function geofences() {
  if (!geofenceCache || Date.now() - geofenceCache.at > 30000) {
    const rows = await query(`SELECT g.*, COALESCE((SELECT array_agg(asset_id) FROM geofence_asset WHERE geofence_id = g.id), '{}') AS asset_ids
      FROM geofence g WHERE g.active`);
    geofenceCache = { at: Date.now(), rows };
  }
  return geofenceCache.rows;
}

export interface IngestOptions { alerts?: boolean; meters?: boolean }

/**
 * Store positions and update each asset's state. Unknown device IDs are registered (unlinked) so they
 * can be linked to an asset in settings. Duplicate (device, time) pairs are ignored.
 */
export async function ingest(positions: Position[], sourceId: string | null, opts: IngestOptions = {}) {
  const s = await telematicsSettings();
  const fences = await geofences();
  const byDevice = new Map<string, Position[]>();
  for (const p of positions) byDevice.set(p.device_id, [...(byDevice.get(p.device_id) ?? []), p]);
  let stored = 0, unlinked = 0;
  for (const [uid, list] of byDevice) {
    list.sort((x, y) => x.ts.localeCompare(y.ts));
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      let dev = (await c.query('SELECT * FROM gps_device WHERE device_uid = $1 FOR UPDATE', [uid])).rows[0];
      if (!dev) dev = (await c.query(`INSERT INTO gps_device (device_uid, source_id, name) VALUES ($1,$2,$1) RETURNING *`, [uid, sourceId])).rows[0];
      if (!dev.active) { await c.query('COMMIT'); continue; }
      let state = dev.asset_id ? (await c.query('SELECT * FROM asset_telemetry WHERE asset_id = $1 FOR UPDATE', [dev.asset_id])).rows[0] : null;
      const asset = dev.asset_id ? (await c.query('SELECT * FROM asset WHERE id = $1', [dev.asset_id])).rows[0] : null;
      for (const p of list) {
        const ins = (await c.query(`INSERT INTO gps_position (device_id, asset_id, ts, lat, lng, speed_kmh, heading, ignition, odometer_km, engine_hours)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (device_id, ts) DO NOTHING RETURNING id`,
          [dev.id, dev.asset_id, p.ts, p.lat, p.lng, p.speed_kmh ?? 0, p.heading ?? null, p.ignition ?? null, p.odometer_km ?? null, p.engine_hours ?? null])).rows[0];
        if (!ins) continue;
        stored++;
        if (!asset) { unlinked++; continue; }
        if (state && new Date(p.ts) <= new Date(state.ts)) continue; // late data: history only
        state = await nextState(c, asset, dev, state, p, s, fences, opts);
      }
      const last = list.at(-1)!.ts;
      await c.query('UPDATE gps_device SET last_seen_at = GREATEST(COALESCE(last_seen_at, $2::timestamptz), $2::timestamptz) WHERE id = $1', [dev.id, last]);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally { c.release(); }
  }
  return { received: positions.length, stored, unlinked };
}

async function nextState(c: pg.PoolClient, asset: any, dev: any, prev: any, p: Position, s: TelematicsSettings, fences: any[], opts: IngestOptions) {
  const alerts = opts.alerts !== false;
  const speed = Number(p.speed_kmh ?? 0);
  const status = statusOf(speed, p.ignition);
  const where = { asset_id: asset.id, device_id: dev.id, ts: p.ts, lat: p.lat, lng: p.lng };
  const label = `${asset.asset_no} ${asset.name}`;

  const idleSince = status === 'idle' ? (prev?.status === 'idle' && prev.idle_since ? prev.idle_since : p.ts) : null;
  let idleAlerted = status === 'idle' ? !!prev?.idle_alerted : false;
  if (alerts && idleSince && !idleAlerted && (new Date(p.ts).getTime() - new Date(idleSince).getTime()) / 60000 >= s.idle_minutes) {
    await alert(c, { ...where, type: 'idling', message: `${label} idling with engine on for ${s.idle_minutes}+ minutes`, data: { since: idleSince } });
    idleAlerted = true;
  }
  const overspeeding = speed > s.overspeed_kmh;
  if (alerts && overspeeding && !prev?.overspeeding) {
    await alert(c, { ...where, type: 'overspeed', severity: 'critical', message: `${label} at ${speed} km/h (limit ${s.overspeed_kmh})`, data: { speed_kmh: speed } });
  }
  const applies = (g: any) => !g.asset_ids.length || g.asset_ids.includes(asset.id);
  const inside: string[] = fences.filter((g) => applies(g) && insideGeofence(g, p.lat, p.lng)).map((g) => g.id);
  if (alerts && prev) {
    for (const g of fences) {
      const was = prev.inside.includes(g.id), is = inside.includes(g.id);
      if (!was && is && g.alert_on_enter) await alert(c, { ...where, type: 'geofence_enter', severity: 'info', message: `${label} entered ${g.name}`, data: { geofence_id: g.id } });
      if (was && !is && g.alert_on_exit) await alert(c, { ...where, type: 'geofence_exit', message: `${label} left ${g.name}`, data: { geofence_id: g.id } });
    }
  }
  const lt = localTime(p.ts, s.timezone);
  let oohOn = prev?.out_of_hours_alerted_on ? String(prev.out_of_hours_alerted_on).slice(0, 10) : null;
  if (alerts && (speed > 3 || p.ignition) && !withinWorkHours(p.ts, s) && oohOn !== lt.date) {
    await alert(c, { ...where, type: 'out_of_hours', message: `${label} in use outside working hours (${lt.hm})` });
    oohOn = lt.date;
  }
  if (alerts && p.tamper) {
    await alert(c, { ...where, type: 'tamper', severity: 'critical', message: `${label}: tracker reports tampering or power cut` });
  }

  // odometer and engine hours into the asset's meters, every 6 hours at most (maintenance plans and units-of-production use them)
  let synced = prev?.meters_synced_at ?? null;
  if (opts.meters !== false && s.update_meters && (p.odometer_km !== undefined || p.engine_hours !== undefined)
    && (!synced || new Date(p.ts).getTime() - new Date(synced).getTime() >= 6 * 3600e3)) {
    const keys = (await resolveTemplate(asset.category_id)).fields.filter((f) => f.type === 'number' || f.type === 'integer').map((f) => f.key);
    for (const [key, value] of [['odometer', p.odometer_km], ['engine_hours', p.engine_hours], ['running_hours', p.engine_hours]] as const) {
      if (value === undefined || value === null || !keys.includes(key)) continue;
      const cur = Number(asset.attributes?.[key] ?? 0);
      if (value <= cur) continue;
      try { await c.query('SAVEPOINT m'); await recordMeter(c, asset, key, Math.round(Number(value) * 10) / 10, null, 'telematics'); await c.query('RELEASE SAVEPOINT m'); }
      catch { await c.query('ROLLBACK TO SAVEPOINT m'); }
    }
    synced = p.ts;
  }

  return (await c.query(`INSERT INTO asset_telemetry (asset_id, device_id, ts, lat, lng, speed_kmh, heading, ignition, status, odometer_km, engine_hours,
      idle_since, idle_alerted, overspeeding, inside, out_of_hours_alerted_on, offline_alerted, meters_synced_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,false,$17)
    ON CONFLICT (asset_id) DO UPDATE SET device_id=EXCLUDED.device_id, ts=EXCLUDED.ts, lat=EXCLUDED.lat, lng=EXCLUDED.lng, speed_kmh=EXCLUDED.speed_kmh,
      heading=EXCLUDED.heading, ignition=EXCLUDED.ignition, status=EXCLUDED.status, odometer_km=COALESCE(EXCLUDED.odometer_km, asset_telemetry.odometer_km),
      engine_hours=COALESCE(EXCLUDED.engine_hours, asset_telemetry.engine_hours), idle_since=EXCLUDED.idle_since, idle_alerted=EXCLUDED.idle_alerted,
      overspeeding=EXCLUDED.overspeeding, inside=EXCLUDED.inside, out_of_hours_alerted_on=EXCLUDED.out_of_hours_alerted_on, offline_alerted=false,
      meters_synced_at=EXCLUDED.meters_synced_at
    RETURNING *`,
  [asset.id, dev.id, p.ts, p.lat, p.lng, speed, p.heading ?? null, p.ignition ?? null, status, p.odometer_km ?? null, p.engine_hours ?? null,
    idleSince, idleAlerted, overspeeding, inside, oohOn, synced])).rows[0];
}

/** Mark trackers that stopped reporting as offline (once), with an alert. */
export async function checkOffline() {
  const s = await telematicsSettings();
  const gone = await query(`UPDATE asset_telemetry t SET status = 'offline', offline_alerted = true
    WHERE t.ts < now() - ($1 || ' minutes')::interval AND NOT t.offline_alerted
    RETURNING t.asset_id, t.device_id, t.ts, t.lat, t.lng`, [String(s.offline_minutes)]);
  for (const g of gone) {
    const a = await one('SELECT asset_no, name, status FROM asset WHERE id = $1', [g.asset_id]);
    if (!a || a.status === 'disposed') continue;
    const msg = `${a.asset_no} ${a.name}: no GPS data for ${s.offline_minutes}+ minutes`;
    const x = await one(`INSERT INTO telematics_alert (asset_id, device_id, type, message, ts, lat, lng) VALUES ($1,$2,'offline',$3,now(),$4,$5) RETURNING id`,
      [g.asset_id, g.device_id, msg, g.lat, g.lng]);
    await notify(null, { type: 'gps_alert', severity: 'warning', title: msg, link: '/fleet', roles: ['fleet_manager'], dedupe: `gps:${x.id}` });
  }
  return gone.length;
}

// ---------------------------------------------------------------- trips and utilisation

export interface Trip { start: string; end: string; distance_km: number; max_speed: number; minutes: number; from: [number, number]; to: [number, number] }

/** Split a day's positions into trips; a stop of `stopMinutes` or more ends a trip. */
export function trips(points: { ts: string; lat: number; lng: number; speed_kmh: number; ignition: boolean | null }[], stopMinutes = 5) {
  const out: Trip[] = [];
  let cur: Trip | null = null, lastMoving: typeof points[number] | null = null, prev: typeof points[number] | null = null;
  let engine = 0, moving = 0, distance = 0, maxSpeed = 0;
  for (const p of points) {
    const isMoving = Number(p.speed_kmh) > 3;
    if (prev) {
      const dt = Math.min((new Date(p.ts).getTime() - new Date(prev.ts).getTime()) / 3600e3, 10 / 60); // gaps over 10 minutes are not counted
      if (prev.ignition || Number(prev.speed_kmh) > 3) engine += dt;
      if (Number(prev.speed_kmh) > 3) moving += dt;
      const d = distanceKm(Number(prev.lat), Number(prev.lng), Number(p.lat), Number(p.lng));
      if (isMoving || Number(prev.speed_kmh) > 3) { distance += d; if (cur) cur.distance_km += d; }
    }
    maxSpeed = Math.max(maxSpeed, Number(p.speed_kmh));
    if (isMoving) {
      if (cur && lastMoving && (new Date(p.ts).getTime() - new Date(lastMoving.ts).getTime()) / 60000 >= stopMinutes) {
        out.push(cur); cur = null;
      }
      if (!cur) cur = { start: p.ts, end: p.ts, distance_km: 0, max_speed: 0, minutes: 0, from: [Number(p.lat), Number(p.lng)], to: [Number(p.lat), Number(p.lng)] };
      cur.end = p.ts; cur.to = [Number(p.lat), Number(p.lng)]; cur.max_speed = Math.max(cur.max_speed, Number(p.speed_kmh));
      lastMoving = p;
    }
    prev = p;
  }
  if (cur) out.push(cur);
  for (const t of out) { t.minutes = Math.round((new Date(t.end).getTime() - new Date(t.start).getTime()) / 60000); t.distance_km = Math.round(t.distance_km * 10) / 10; }
  const r1 = (n: number) => Math.round(n * 10) / 10;
  return { trips: out, summary: { distance_km: r1(distance), engine_hours: Math.round(engine * 100) / 100, moving_hours: Math.round(moving * 100) / 100,
    idle_hours: Math.round((engine - moving) * 100) / 100, max_speed: maxSpeed, trips: out.length } };
}

/** Engine-on, moving and idle hours, distance and days used per tracked asset between two instants. */
export async function utilisation(from: string, to: string, s: TelematicsSettings) {
  const rows = await query(`WITH p AS (
      SELECT asset_id, ts, lat::float, lng::float, speed_kmh::float AS speed, ignition,
        lag(ts) OVER w AS pts, lag(lat::float) OVER w AS plat, lag(lng::float) OVER w AS plng, lag(speed_kmh::float) OVER w AS pspeed, lag(ignition) OVER w AS pign
      FROM gps_position WHERE asset_id IS NOT NULL AND ts >= $1 AND ts < $2 WINDOW w AS (PARTITION BY asset_id ORDER BY ts))
    SELECT p.asset_id, a.asset_no, a.name, c.name AS category_name,
      COALESCE(sum(LEAST(extract(epoch FROM p.ts - p.pts), 600)) FILTER (WHERE p.pign OR p.pspeed > 3), 0) / 3600 AS engine_hours,
      COALESCE(sum(LEAST(extract(epoch FROM p.ts - p.pts), 600)) FILTER (WHERE p.pspeed > 3), 0) / 3600 AS moving_hours,
      COALESCE(sum(2 * 6371 * asin(LEAST(1, sqrt(power(sin(radians(p.lat - p.plat) / 2), 2)
        + cos(radians(p.plat)) * cos(radians(p.lat)) * power(sin(radians(p.lng - p.plng) / 2), 2))))) FILTER (WHERE p.speed > 3 OR p.pspeed > 3), 0) AS distance_km,
      count(DISTINCT (p.ts AT TIME ZONE $3)::date) FILTER (WHERE p.ignition OR p.speed > 3) AS days_used,
      max(p.speed) AS max_speed
    FROM p JOIN asset a ON a.id = p.asset_id JOIN asset_category c ON c.id = a.category_id
    GROUP BY p.asset_id, a.asset_no, a.name, c.name ORDER BY a.asset_no`, [from, to, s.timezone]);
  // available hours: working hours on working days in the range
  const [h1, m1] = s.work_start.split(':').map(Number), [h2, m2] = s.work_end.split(':').map(Number);
  const perDay = Math.max(0, (h2 * 60 + m2 - h1 * 60 - m1) / 60);
  let days = 0;
  for (let d = new Date(from); d < new Date(to); d = new Date(d.getTime() + 864e5)) if (s.work_days.includes(localTime(d, s.timezone).day)) days++;
  const available = perDay * days;
  return {
    available_hours: available, work_days: days,
    rows: rows.map((r) => {
      const engine = Number(r.engine_hours), moving = Number(r.moving_hours);
      return { asset_id: r.asset_id, asset_no: r.asset_no, name: r.name, category: r.category_name,
        engine_hours: Math.round(engine * 10) / 10, moving_hours: Math.round(moving * 10) / 10, idle_hours: Math.round((engine - moving) * 10) / 10,
        idle_percent: engine ? Math.round(((engine - moving) / engine) * 100) : 0, distance_km: Math.round(Number(r.distance_km)),
        days_used: Number(r.days_used), max_speed: Number(r.max_speed ?? 0),
        utilisation_percent: available ? Math.round((engine / available) * 100) : 0 };
    }),
  };
}

// ---------------------------------------------------------------- simulator

/**
 * A repeatable day for each simulated asset: from 08:00 local, cycles of 100 minutes (40 driving,
 * 12 idling, 48 parked) on a figure-of-eight route through its base, until 18:00 (or later for assets set
 * to work overtime). One cycle a day goes further out (leaves its base geofence) and, for road vehicles,
 * includes a burst over the speed limit.
 */
export interface SimProfile { lat: number; lng: number; radius_km: number; far_km: number; speed: number; overspeed: boolean; end_hour: number; offset_min: number }

export function simulate(profile: SimProfile, at: Date, tz: string) {
  const t = localTime(at, tz);
  const [h, m] = t.hm.split(':').map(Number);
  const minute = h * 60 + m + at.getUTCSeconds() / 60 - profile.offset_min;
  const startMin = 8 * 60, endMin = profile.end_hour * 60;
  if (t.day === 7 || minute < startMin || minute >= endMin) return { lat: profile.lat, lng: profile.lng, speed_kmh: 0, ignition: false };
  const k = minute - startMin, cycle = Math.floor(k / 100), inCycle = k % 100;
  if (inCycle >= 40) return { lat: profile.lat, lng: profile.lng, speed_kmh: 0, ignition: inCycle < 52 };
  const far = cycle === 2;
  const r = far ? profile.far_km : profile.radius_km;
  const theta = (inCycle / 40) * 2 * Math.PI;
  // figure of eight through the base: (sin θ, sin θ cos θ)
  const dLat = (r / 111) * Math.sin(theta);
  const dLng = (r / (111 * Math.cos((profile.lat * Math.PI) / 180))) * Math.sin(theta) * Math.cos(theta);
  let speed = Math.round(profile.speed * (0.8 + 0.3 * Math.abs(Math.sin(theta * 3))));
  if (profile.overspeed && cycle === 3 && inCycle >= 15 && inCycle < 19) speed = Math.round(profile.speed * 2.3);
  return { lat: profile.lat + dLat, lng: profile.lng + dLng, speed_kmh: speed, ignition: true, heading: Math.round(((theta * 180) / Math.PI) % 360) };
}

/** Simulated devices with their profiles (base = the asset's location, or the nearest parent location with coordinates). */
export async function simDevices() {
  return query(`WITH RECURSIVE up AS (
      SELECT a.id AS asset_id, l.id, l.parent_id, l.latitude, l.longitude, 0 AS depth FROM asset a JOIN location l ON l.id = a.location_id
      UNION ALL SELECT up.asset_id, l.id, l.parent_id, l.latitude, l.longitude, up.depth + 1 FROM up JOIN location l ON l.id = up.parent_id WHERE up.latitude IS NULL)
    SELECT d.id, d.device_uid, d.asset_id, a.asset_no, a.attributes, c.code AS category_code, p.code AS parent_code,
      (SELECT latitude::float FROM up WHERE up.asset_id = a.id AND latitude IS NOT NULL ORDER BY depth LIMIT 1) AS lat,
      (SELECT longitude::float FROM up WHERE up.asset_id = a.id AND latitude IS NOT NULL ORDER BY depth LIMIT 1) AS lng,
      t.odometer_km::float AS odometer_km, t.engine_hours::float AS engine_hours, t.ts AS last_ts
    FROM gps_device d JOIN telematics_source s ON s.id = d.source_id AND s.kind = 'simulator'
    JOIN asset a ON a.id = d.asset_id JOIN asset_category c ON c.id = a.category_id LEFT JOIN asset_category p ON p.id = c.parent_id
    LEFT JOIN asset_telemetry t ON t.asset_id = a.id
    WHERE d.active AND a.status NOT IN ('disposed','lost')`);
}

export function profileFor(d: any): SimProfile {
  const code = d.parent_code ?? d.category_code;
  const seed = parseInt(crypto.createHash('md5').update(d.asset_id).digest('hex').slice(0, 6), 16);
  const base = { lat: d.lat ?? 19.076, lng: d.lng ?? 72.8777, offset_min: seed % 25 };
  if (code === 'HEQ') return { ...base, radius_km: 0.25, far_km: 0.5, speed: 6, overspeed: false, end_hour: 20.5 }; // works late: out-of-hours alert
  if (code === 'VEH') return { ...base, radius_km: 1.5, far_km: 6, speed: 40, overspeed: true, end_hour: 18 };
  return { ...base, radius_km: 0.4, far_km: 0.8, speed: 10, overspeed: false, end_hour: 18 };
}

/** One simulated reading per device at `at`; odometer and engine hours carry on from the last state. */
export async function simulatorTick(at = new Date(), opts: IngestOptions = {}) {
  const s = await telematicsSettings();
  const devs = await simDevices();
  const positions: Position[] = [];
  for (const d of devs) {
    const p = simulate(profileFor(d), at, s.timezone);
    const hours = d.last_ts ? Math.max(0, Math.min((at.getTime() - new Date(d.last_ts).getTime()) / 3600e3, 1)) : 0;
    const odo = (d.odometer_km ?? Number(d.attributes?.odometer ?? 0)) + p.speed_kmh * hours;
    const eng = (d.engine_hours ?? Number(d.attributes?.engine_hours ?? d.attributes?.running_hours ?? 0)) + (p.ignition ? hours : 0);
    positions.push({ device_id: d.device_uid, ts: at.toISOString(), ...p, odometer_km: Math.round(odo * 10) / 10, engine_hours: Math.round(eng * 100) / 100 });
  }
  if (!positions.length) return { received: 0, stored: 0, unlinked: 0 };
  const src = await one(`SELECT id FROM telematics_source WHERE kind = 'simulator' LIMIT 1`);
  return ingest(positions, src?.id ?? null, opts);
}

/** Fill in history for the simulated devices, every `stepMinutes`, without raising alerts for the past. */
export async function simulatorBackfill(days: number, stepMinutes = 2) {
  // on a fixed grid, so running it again does not store the same moments twice
  const step = stepMinutes * 60e3, end = Math.floor(Date.now() / step) * step;
  let n = 0;
  for (let t = end - days * 864e5; t <= end; t += step) {
    n += (await simulatorTick(new Date(t), { alerts: t > end - 60 * 60e3, meters: t > end - 60 * 60e3 })).stored;
  }
  return n;
}

/** Create the simulator source and a simulated tracker for each asset. */
export async function addSimulatedDevices(assetIds: string[], userId: string | null) {
  let src = await one(`SELECT id FROM telematics_source WHERE kind = 'simulator' LIMIT 1`);
  if (!src) src = await one(`INSERT INTO telematics_source (name, kind, created_by) VALUES ('Simulator', 'simulator', $1) RETURNING id`, [userId]);
  const out = [];
  for (const id of assetIds) {
    const a = await one('SELECT id, asset_no FROM asset WHERE id = $1', [id]);
    if (!a) continue;
    const existing = await one('SELECT id FROM gps_device WHERE asset_id = $1', [id]);
    if (existing) continue;
    out.push(await one(`INSERT INTO gps_device (device_uid, source_id, asset_id, name) VALUES ($1,$2,$3,$4)
      ON CONFLICT (device_uid) DO UPDATE SET asset_id = EXCLUDED.asset_id, source_id = EXCLUDED.source_id RETURNING *`,
      [`SIM-${a.asset_no}`, src.id, a.id, `Simulated tracker ${a.asset_no}`]));
  }
  return out;
}
