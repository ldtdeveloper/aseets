/**
 * Phase 4: GPS intake, state and alerts, geofences, meters, trips, utilisation, offline and the simulator,
 * end to end against DATABASE_URL. Uses its own devices and assets; telematics settings are put back at the end.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { seed } from '../src/seed.js';
import {
  checkOffline, DEFAULT_TELEMATICS, distanceKm, insideGeofence, localTime, simulate, trips, withinWorkHours,
} from '../src/telematics.js';

let server: Server;
let base = '';
let token = '';
const stamp = String(Date.now());

async function api(method: string, path: string, body?: unknown, tok = token, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* csv */ }
  return { status: res.status, body: parsed };
}
const login = async (email: string, password: string) => (await api('POST', '/auth/login', { email, password }, '')).body?.token as string | undefined;

// yesterday, UTC, so everything is in the past and in a known time zone
const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
const at = (hm: string) => `${day}T${hm}:00Z`;
const BASE = { lat: 18.52, lng: 73.85 };

before(async () => {
  await seed();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  token = (await login(process.env.ADMIN_EMAIL ?? 'admin@example.com', process.env.ADMIN_PASSWORD ?? 'admin12345'))!;
  const r = await api('PUT', '/settings/telematics', { ...DEFAULT_TELEMATICS, timezone: 'UTC', work_start: '07:00', work_end: '20:00',
    work_days: [1, 2, 3, 4, 5, 6, 7], overspeed_kmh: 80, idle_minutes: 15, offline_minutes: 30, update_meters: true, simulator_enabled: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});
after(async () => {
  await api('PUT', '/settings/telematics', DEFAULT_TELEMATICS);
  server.close();
  await pool.end();
});

// ---------------------------------------------------------------- pure functions

test('geometry: distance, circle and polygon geofences', () => {
  assert.ok(Math.abs(distanceKm(19.076, 72.8777, 18.5204, 73.8567) - 120) < 5, 'Mumbai to Pune is about 120 km');
  const circle = { shape: 'circle', center_lat: 18.52, center_lng: 73.85, radius_m: 1000 };
  assert.ok(insideGeofence(circle, 18.524, 73.85));
  assert.ok(!insideGeofence(circle, 18.53, 73.85));
  const square = { shape: 'polygon', polygon: [[18.5, 73.8], [18.5, 73.9], [18.6, 73.9], [18.6, 73.8]] };
  assert.ok(insideGeofence(square, 18.55, 73.85));
  assert.ok(!insideGeofence(square, 18.65, 73.85));
});

test('working hours in the configured time zone', () => {
  const s = { ...DEFAULT_TELEMATICS, timezone: 'Asia/Kolkata', work_days: [1, 2, 3, 4, 5, 6] };
  assert.deepEqual(localTime('2026-11-12T03:00:00Z', 'Asia/Kolkata'), { day: 4, hm: '08:30', date: '2026-11-12' });
  assert.ok(withinWorkHours('2026-11-12T03:00:00Z', s));
  assert.ok(!withinWorkHours('2026-11-12T16:00:00Z', s), '21:30 IST');
  assert.ok(!withinWorkHours('2026-11-15T05:00:00Z', s), 'Sunday');
});

test('trips: a stop of 5 minutes or more splits trips; engine, moving and idle hours', () => {
  const p = (hm: string, speed: number, ign: boolean, dLat = 0) => ({ ts: at(hm), lat: BASE.lat + dLat, lng: BASE.lng, speed_kmh: speed, ignition: ign });
  const r = trips([p('08:00', 0, true), p('08:01', 40, true, 0.005), p('08:02', 40, true, 0.01), p('08:03', 0, true, 0.01),
    p('08:10', 0, false, 0.01), p('09:00', 30, true, 0.015), p('09:01', 0, false, 0.02)]);
  assert.equal(r.trips.length, 2);
  assert.ok(r.summary.distance_km > 1.5 && r.summary.distance_km < 2.5, String(r.summary.distance_km));
  assert.ok(r.summary.moving_hours > 0 && r.summary.engine_hours >= r.summary.moving_hours);
  assert.equal(r.summary.max_speed, 40);
});

test('simulator: parked at its base at night and on Sundays, driving round it in the day', () => {
  const profile = { ...BASE, radius_km: 1.5, far_km: 6, speed: 40, overspeed: true, end_hour: 18, offset_min: 0 };
  const night = simulate(profile, new Date('2026-11-12T20:00:00Z'), 'UTC');
  assert.deepEqual([night.lat, night.lng, night.speed_kmh, night.ignition], [BASE.lat, BASE.lng, 0, false]);
  const driving = simulate(profile, new Date('2026-11-12T08:10:00Z'), 'UTC');
  assert.ok(driving.speed_kmh > 0 && driving.ignition);
  assert.ok(distanceKm(BASE.lat, BASE.lng, driving.lat, driving.lng) < 1.6);
  const fast = simulate(profile, new Date('2026-11-12T13:16:00Z'), 'UTC'); // cycle 3, minute 16
  assert.ok(fast.speed_kmh > 70, String(fast.speed_kmh));
  assert.equal(simulate(profile, new Date('2026-11-15T10:00:00Z'), 'UTC').speed_kmh, 0, 'Sunday');
});

// ---------------------------------------------------------------- API

test('intake with an API key; state, alerts, geofence, meters, trips, utilisation, offline', async () => {
  // a provider key
  let r = await api('POST', '/telematics/sources', { name: `Test provider ${stamp}` });
  assert.equal(r.status, 201);
  const key = r.body.api_key;
  assert.match(key, /^tk_/);
  const send = (positions: object[], k = key) => api('POST', '/telematics/ingest', { positions }, '', { 'x-api-key': k });
  assert.equal((await send([{ device_id: 'x', ts: at('08:00'), lat: 1, lng: 1 }], 'tk_wrong')).status, 401);

  // unknown devices are registered, unlinked
  const imei = `35${stamp}`;
  r = await send([{ device_id: imei, ts: at('06:00'), lat: BASE.lat, lng: BASE.lng }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.stored, r.body.unlinked], [1, 1]);
  const dev = (await api('GET', '/telematics/devices')).body.find((d: any) => d.device_uid === imei);
  assert.ok(dev && !dev.asset_id);

  // link it to a new truck and draw a 1 km fence round the yard
  const veh = (await api('GET', '/categories')).body.find((c: any) => c.code === 'VEH');
  const truck = (await api('POST', '/assets', { category_id: veh.id, name: `GPS test truck ${stamp}`, attributes: { registration_no: `GPS${stamp}`, odometer: 1000 } })).body;
  assert.equal((await api('PUT', `/telematics/devices/${dev.id}`, { device_uid: imei, asset_id: truck.id, active: true })).status, 200);
  r = await api('POST', '/telematics/geofences', { name: `Yard ${stamp}`, shape: 'circle', center_lat: BASE.lat, center_lng: BASE.lng, radius_m: 1000,
    alert_on_enter: false, alert_on_exit: true, asset_ids: [truck.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await api('POST', '/telematics/geofences', { name: 'bad', shape: 'polygon', polygon: [[1, 1], [2, 2]] })).status, 400);

  const pos = (hm: string, extra: object = {}) => ({ device_id: imei, ts: at(hm), ...BASE, speed_kmh: 0, ignition: true, ...extra });
  r = await send([
    pos('08:00', { odometer_km: 1010 }),
    pos('08:20'),                                                                  // idle 20 minutes
    pos('08:21', { speed_kmh: 50, lat: BASE.lat + 0.004 }),
    pos('08:22', { speed_kmh: 95, lat: BASE.lat + 0.008 }),                        // overspeed
    pos('08:23', { speed_kmh: 60, lat: BASE.lat + 0.02, odometer_km: 1013 }),      // 2 km out: leaves the yard
    pos('08:40', { speed_kmh: 0, ignition: false, lat: BASE.lat + 0.02, tamper: true }),
    pos('22:00', { speed_kmh: 30, lat: BASE.lat + 0.021 }),                        // out of hours
    pos('22:05', { speed_kmh: 0, ignition: false, lat: BASE.lat + 0.021 }),
  ]);
  assert.equal(r.body.stored, 8);
  assert.equal((await send([pos('08:20')])).body.stored, 0, 'duplicates ignored');
  assert.equal((await send([pos('07:00')])).body.stored, 1, 'late data kept as history');

  const alerts = (await api('GET', `/telematics/alerts?asset_id=${truck.id}`)).body.rows.map((a: any) => a.type).sort();
  assert.deepEqual(alerts, ['geofence_exit', 'idling', 'out_of_hours', 'overspeed', 'tamper']);

  const live = (await api('GET', '/telematics/live')).body;
  const me = live.assets.find((a: any) => a.asset_id === truck.id);
  assert.equal(me.status, 'stopped');
  assert.equal(me.ts, new Date(at('22:05')).toISOString(), 'late data did not move the state back');
  assert.equal((await api('GET', `/assets/${truck.id}`)).body.attributes.odometer, 1010, 'odometer synced (at most every 6 hours)');

  const track = (await api('GET', `/telematics/assets/${truck.id}/track?date=${day}`)).body;
  assert.equal(track.points.length, 9);
  assert.equal(track.trips.length, 2);
  assert.ok(track.summary.distance_km > 2);
  assert.ok(track.days_with_data.includes(day));

  const u = (await api('GET', `/telematics/utilisation?from=${day}&to=${day}`)).body;
  const row = u.rows.find((x: any) => x.asset_id === truck.id);
  assert.ok(row.engine_hours > 0 && row.distance_km >= 2, JSON.stringify(row));
  assert.equal(u.available_hours, 13);
  assert.match((await api('GET', `/telematics/utilisation?from=${day}&to=${day}&format=csv`)).body, /Utilisation %/);

  // quiet for more than 30 minutes: offline, once
  assert.ok((await checkOffline()) >= 1);
  assert.equal(await checkOffline(), 0);
  assert.equal((await api('GET', '/telematics/live')).body.assets.find((a: any) => a.asset_id === truck.id).status, 'offline');
  assert.ok((await api('GET', `/telematics/alerts?asset_id=${truck.id}&type=offline`)).body.total >= 1);

  const one = (await api('GET', `/telematics/alerts?asset_id=${truck.id}`)).body.rows[0];
  assert.equal((await api('POST', '/telematics/alerts/acknowledge', { ids: [one.id] })).body.acknowledged, 1, 'single alert by id (ids come back as strings)');
  r = await api('POST', '/telematics/alerts/acknowledge', { all: true });
  assert.ok(r.body.acknowledged >= 5);
  assert.equal((await api('GET', `/telematics/alerts?asset_id=${truck.id}`)).body.total, 0);
  assert.equal((await api('GET', `/telematics/alerts?asset_id=${truck.id}&status=all`)).body.total, 6);

  // switching the key off stops intake
  const src = (await api('GET', '/telematics/sources')).body.find((s: any) => s.name === `Test provider ${stamp}`);
  await api('PUT', `/telematics/sources/${src.id}`, { active: false });
  assert.equal((await send([pos('23:00')])).status, 401);
});

test('simulated trackers report through the same pipeline; employees cannot see the map', async () => {
  const heq = (await api('GET', '/categories')).body.find((c: any) => c.code === 'HEQ');
  const loc = (await api('GET', '/locations')).body.find((l: any) => l.latitude) ?? null;
  const ex = (await api('POST', '/assets', { category_id: heq.id, name: `Sim excavator ${stamp}`, location_id: loc?.id,
    attributes: { equipment_type: 'Excavator', serial_no: `SIM${stamp}` } })).body;
  const r = await api('POST', '/telematics/simulator/devices', { asset_ids: [ex.id], backfill_days: 0 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.added, 1);
  const live = (await api('GET', '/telematics/live')).body.assets.find((a: any) => a.asset_id === ex.id);
  assert.ok(live, 'reported once');
  assert.equal(live.device_uid, `SIM-${ex.asset_no}`);

  const emp = await login('employee@example.com', 'demo12345');
  if (emp) assert.equal((await api('GET', '/telematics/live', undefined, emp)).status, 403);
  assert.ok('fleet' in (await api('GET', '/dashboard')).body);
});
