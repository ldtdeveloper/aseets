/**
 * Phase 2: maintenance plans, work orders and meter readings, end to end against DATABASE_URL.
 * Creates its own assets and users with unique names; does not delete anything.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { seed } from '../src/seed.js';
import { addInterval } from '../src/routes/maintenance.js';

let server: Server;
let base = '';
let token = '';
const stamp = String(Date.now());

async function api(method: string, path: string, body?: unknown, tok = token) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const login = async (email: string, password: string) => (await api('POST', '/auth/login', { email, password }, '')).body?.token as string | undefined;
const today = () => new Date().toISOString().slice(0, 10);

async function newVehicle(odometer: number) {
  const veh = (await api('GET', '/categories')).body.find((c: any) => c.code === 'VEH');
  const r = await api('POST', '/assets', { category_id: veh.id, name: `PM test truck ${stamp}`, attributes: { registration_no: `PM${stamp}${odometer}`, odometer } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
const assetStatus = async (id: string) => (await api('GET', `/assets/${id}`)).body.status;

before(async () => {
  await seed();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  token = (await login(process.env.ADMIN_EMAIL ?? 'admin@example.com', process.env.ADMIN_PASSWORD ?? 'admin12345'))!;
  assert.ok(token);
});
after(async () => { server.close(); await pool.end(); });

test('interval arithmetic clamps to month ends', () => {
  assert.equal(addInterval('2026-01-31', 1, 'month'), '2026-02-28');
  assert.equal(addInterval('2024-01-31', 1, 'month'), '2024-02-29');
  assert.equal(addInterval('2024-02-29', 1, 'year'), '2025-02-28');
  assert.equal(addInterval('2026-11-12', 2, 'week'), '2026-11-26');
  assert.equal(addInterval('2026-11-12', 3, 'month'), '2027-02-12');
  assert.equal(addInterval('2026-12-31', 1, 'day'), '2027-01-01');
});

test('plan schedule rules are validated', async () => {
  const a = await newVehicle(10);
  assert.equal((await api('POST', '/maintenance-plans', { asset_ids: [a.id], name: 'Nothing' })).status, 400, 'needs a schedule');
  assert.equal((await api('POST', '/maintenance-plans', { asset_ids: [a.id], name: 'Half', interval_value: 3 })).status, 400, 'needs a unit');
  assert.equal((await api('POST', '/maintenance-plans', { asset_ids: [a.id], name: 'Bad meter', meter_key: 'wings', meter_interval: 5 })).status, 400);
  assert.equal((await api('POST', '/maintenance-plans', { asset_ids: [a.id], name: 'Text meter', meter_key: 'registration_no', meter_interval: 5 })).status, 400);
});

test('preventive maintenance: meter-due plan raises one work order; completing it reschedules the plan', async () => {
  const a = await newVehicle(1000);
  let r = await api('POST', '/maintenance-plans', {
    asset_ids: [a.id], name: 'Oil service', interval_value: 6, interval_unit: 'month', meter_key: 'odometer', meter_interval: 5000,
    meter_lead: 500, lead_days: 7, checklist: [{ label: 'Change oil', required: true }, 'Check tyres'],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const plan = r.body[0];
  assert.equal(plan.next_due_date, addInterval(today(), 6, 'month'));
  assert.equal(Number(plan.next_due_meter), 6000);

  await api('POST', '/maintenance-plans/generate');
  assert.equal((await api('GET', `/work-orders?plan_id=${plan.id}`)).body.total, 0, 'not due yet');

  // meter readings: history, attribute updated, never backwards
  assert.equal((await api('POST', `/assets/${a.id}/meter-readings`, { meter_key: 'odometer', value: 5600 })).status, 201);
  assert.equal((await api('POST', `/assets/${a.id}/meter-readings`, { meter_key: 'odometer', value: 5000 })).status, 400);
  assert.equal((await api('POST', `/assets/${a.id}/meter-readings`, { meter_key: 'vin', value: 5 })).status, 400);
  assert.equal((await api('GET', `/assets/${a.id}`)).body.attributes.odometer, 5600);
  assert.equal((await api('GET', `/assets/${a.id}/meter-readings`)).body.length, 1);
  assert.equal((await api('GET', `/maintenance-plans/${plan.id}`)).body.due_state, 'due');

  await api('POST', '/maintenance-plans/generate');
  await api('POST', '/maintenance-plans/generate');
  r = await api('GET', `/work-orders?plan_id=${plan.id}`);
  assert.equal(r.body.total, 1, 'generated once, however often it runs');
  const wo = r.body.rows[0];
  assert.match(wo.wo_no, /^WO-\d{5}$/);
  assert.equal(wo.status, 'open');
  assert.equal(wo.type, 'preventive');
  assert.equal(wo.checklist.length, 2);

  assert.equal((await api('POST', `/work-orders/${wo.id}/complete`, { resolution: 'x' })).status, 400, 'must be started first');
  assert.equal((await api('POST', `/work-orders/${wo.id}/start`)).status, 200);
  assert.equal(await assetStatus(a.id), 'under_maintenance', 'asset taken offline');
  assert.equal((await api('POST', `/assets/${a.id}/assign`, { user_id: (await api('GET', '/users')).body[0].id })).status, 400, 'cannot assign while in the workshop');

  assert.equal((await api('POST', `/work-orders/${wo.id}/labour`, { worker_name: 'Outside fitter', hours: 2, rate: 500 })).status, 201);
  assert.equal((await api('POST', `/work-orders/${wo.id}/parts`, { description: 'Oil filter', quantity: 2, unit_cost: 300 })).status, 201);
  r = await api('POST', `/work-orders/${wo.id}/complete`, { resolution: 'Oil changed' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Change oil/, 'required checklist item');
  assert.equal((await api('PUT', `/work-orders/${wo.id}/checklist`, { items: [{ done: true }, { done: false, note: 'skipped' }] })).status, 200);
  assert.equal((await api('POST', `/work-orders/${wo.id}/complete`, {})).status, 400, 'needs a description of the work');
  r = await api('POST', `/work-orders/${wo.id}/complete`, { resolution: 'Oil and filter changed', meter_reading: 5900 });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  assert.equal(await assetStatus(a.id), 'available', 'back in service');
  const detail = (await api('GET', `/work-orders/${wo.id}`)).body;
  assert.equal(Number(detail.labour_cost), 1000);
  assert.equal(Number(detail.parts_cost), 600);
  assert.equal(detail.total_cost, 1600);
  assert.equal(Number(detail.meter_reading), 5900);
  assert.ok(detail.checklist[0].done_by);
  assert.ok(detail.events.some((e: any) => e.event_type === 'complete'));

  const p2 = (await api('GET', `/maintenance-plans/${plan.id}`)).body;
  assert.equal(p2.last_done_date, today());
  assert.equal(Number(p2.last_done_meter), 5900);
  assert.equal(Number(p2.next_due_meter), 10900);
  assert.equal(p2.next_due_date, addInterval(today(), 6, 'month'));
  assert.equal(p2.due_state, 'scheduled');
  assert.equal(p2.history.length, 1);
  assert.equal((await api('GET', `/assets/${a.id}`)).body.attributes.odometer, 5900);

  assert.equal((await api('POST', `/work-orders/${wo.id}/labour`, { worker_name: 'x', hours: 1 })).status, 201, 'cost can be added before closing');
  assert.equal((await api('POST', `/work-orders/${wo.id}/close`)).status, 200);
  assert.equal((await api('POST', `/work-orders/${wo.id}/parts`, { description: 'late', quantity: 1 })).status, 400, 'closed is read-only');

  const types = (await api('GET', `/assets/${a.id}`)).body.events.map((e: any) => e.event_type);
  for (const t of ['maintenance_plan_added', 'work_order_created', 'maintenance_started', 'maintenance_completed', 'work_order_completed', 'meter_reading']) {
    assert.ok(types.includes(t), t);
  }
  const m = (await api('GET', `/assets/${a.id}/maintenance`)).body;
  assert.equal(m.plans.length, 1);
  assert.equal(m.work_orders.length, 1);
  assert.equal(Number(m.totals.cost_total), 1600 + 0, 'labour added after completion has no rate');
  assert.ok(m.meter_fields.some((f: any) => f.key === 'odometer' && f.current === 5900));
});

test('time-based plan with an overdue date is raised; editing a plan keeps unspecified fields', async () => {
  const a = await newVehicle(20);
  const r = await api('POST', '/maintenance-plans', { asset_ids: [a.id], name: 'Monthly check', interval_value: 1, interval_unit: 'month',
    next_due_date: '2020-01-01', checklist: ['Walk round'] });
  const plan = r.body[0];
  assert.equal((await api('GET', `/maintenance-plans/${plan.id}`)).body.due_state, 'overdue');
  const u = await api('PUT', `/maintenance-plans/${plan.id}`, { priority: 'high' });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(u.body.next_due_date, '2020-01-01');
  assert.equal(u.body.checklist.length, 1);
  assert.equal(u.body.active, true);
  await api('POST', '/maintenance-plans/generate');
  const wos = (await api('GET', `/work-orders?plan_id=${plan.id}`)).body;
  assert.equal(wos.total, 1);
  assert.equal(wos.rows[0].priority, 'high');
  assert.equal(wos.rows[0].overdue, true);

  // an asset with an open work order cannot be disposed; once cancelled it can, and its plans stop
  assert.equal((await api('POST', `/assets/${a.id}/dispose`, { method: 'scrapped', date: today() })).status, 400);
  assert.equal((await api('POST', `/work-orders/${wos.rows[0].id}/cancel`, {})).status, 400, 'needs a reason');
  assert.equal((await api('POST', `/work-orders/${wos.rows[0].id}/cancel`, { reason: 'Vehicle sold' })).status, 200);
  assert.equal((await api('POST', `/assets/${a.id}/dispose`, { method: 'scrapped', date: today() })).status, 200);
  assert.equal((await api('GET', `/maintenance-plans/${plan.id}`)).body.active, false);
});

test('requests: employees raise them for their own assets; technicians work only on their own orders', async () => {
  const empToken = await login('employee@example.com', 'demo12345');
  if (!empToken) return; // demo data not loaded
  const mine = (await api('GET', '/assets', undefined, empToken)).body.rows[0];
  if (!mine) return;
  const other = await newVehicle(30);
  assert.equal((await api('POST', '/work-orders', { asset_id: other.id, title: 'Not mine' }, empToken)).status, 404);
  let r = await api('POST', '/work-orders', { asset_id: mine.id, title: `Screen flickers ${stamp}`, assigned_to: null }, empToken);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const wo = r.body;
  assert.equal(wo.status, 'requested');
  assert.equal((await api('POST', `/work-orders/${wo.id}/start`, {}, empToken)).status, 403);
  assert.equal((await api('POST', `/work-orders/${wo.id}/comments`, { text: 'It is worse in the morning' }, empToken)).status, 201);
  assert.ok((await api('GET', '/work-orders', undefined, empToken)).body.rows.every((w: any) => w.requested_by === wo.requested_by || w.custodian_id === wo.requested_by));

  const mk = async (n: string) => {
    const email = `tech${n}${stamp}@example.com`;
    assert.equal((await api('POST', '/users', { email, name: `Tech ${n}`, role: 'technician', password: 'tech12345' })).status, 201);
    return { token: (await login(email, 'tech12345'))!, id: (await api('GET', '/auth/me', undefined, (await login(email, 'tech12345'))!)).body.id };
  };
  const t1 = await mk('a'), t2 = await mk('b');
  assert.equal((await api('POST', `/work-orders/${wo.id}/accept`, { assigned_to: t1.id }, t1.token)).status, 403, 'technicians cannot accept');
  assert.equal((await api('POST', `/work-orders/${wo.id}/accept`, { assigned_to: t1.id })).status, 200);
  assert.equal((await api('POST', `/work-orders/${wo.id}/start`, {}, t2.token)).status, 400, 'assigned to someone else');
  const before = await assetStatus(mine.id);
  assert.equal((await api('POST', `/work-orders/${wo.id}/start`, {}, t1.token)).status, 200);
  assert.equal(await assetStatus(mine.id), 'under_maintenance');
  assert.equal((await api('POST', `/work-orders/${wo.id}/hold`, { notes: 'Waiting for panel' }, t1.token)).status, 200);
  assert.equal((await api('POST', `/work-orders/${wo.id}/close`, {}, t1.token)).status, 403);
  assert.equal((await api('POST', `/work-orders/${wo.id}/cancel`, { reason: 'Replaced under warranty instead' })).status, 200);
  assert.equal(await assetStatus(mine.id), before, 'cancelling puts the asset back');
  const events = (await api('GET', `/work-orders/${wo.id}`)).body.events.map((e: any) => e.event_type);
  for (const t of ['requested', 'comment', 'accepted', 'start', 'hold', 'cancel']) assert.ok(events.includes(t), t);
});

test('dashboard shows maintenance counts and due services', async () => {
  const r = await api('GET', '/dashboard?days=90');
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.maintenance.open, 'number');
  assert.equal(typeof r.body.maintenance.overdue, 'number');
  assert.ok(r.body.expiring.every((e: any) => e.due));
});
