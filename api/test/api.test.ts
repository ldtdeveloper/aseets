/**
 * End-to-end API tests against a real database (DATABASE_URL). Run `npm run seed` first.
 * Creates its own assets with unique names; does not delete anything.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { seed } from '../src/seed.js';

let server: Server;
let base = '';
let token = '';

async function api(method: string, path: string, body?: unknown, tok = token) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

before(async () => {
  await seed();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const r = await api('POST', '/auth/login', { email: process.env.ADMIN_EMAIL ?? 'admin@example.com', password: process.env.ADMIN_PASSWORD ?? 'admin12345' }, '');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  token = r.body.token;
});
after(async () => { server.close(); await pool.end(); });

test('rejects requests without a token', async () => {
  assert.equal((await api('GET', '/assets', undefined, '')).status, 401);
});

test('all 11 categories are seeded with templates', async () => {
  const r = await api('GET', '/categories');
  const top = r.body.filter((c: any) => !c.parent_id).map((c: any) => c.name);
  for (const n of ['Vehicles', 'Heavy Equipment', 'Plant and Machinery', 'Industrial Equipment', 'Buildings', 'Building Portable',
    'Land', 'Furniture and Fixtures', 'Office Equipment', 'Hardware IT', 'Software IT']) assert.ok(top.includes(n), n);
});

test('sub-category inherits parent fields', async () => {
  const cats = (await api('GET', '/categories')).body;
  const trucks = cats.find((c: any) => c.code === 'VEH-TRK');
  const r = await api('GET', `/categories/${trucks.id}`);
  const keys = r.body.template.fields.map((f: any) => f.key);
  assert.ok(keys.includes('registration_no'), 'inherited');
  assert.ok(keys.includes('axle_count'), 'own');
});

test('vehicle lifecycle: register, validate, assign, maintain, transfer, return, dispose', async () => {
  const cats = (await api('GET', '/categories')).body;
  const veh = cats.find((c: any) => c.code === 'VEH');
  const locs = (await api('GET', '/locations')).body;
  const users = (await api('GET', '/users')).body;

  // missing required field and wrong option are rejected with field-level messages
  let r = await api('POST', '/assets', { category_id: veh.id, name: 'Bad', attributes: { fuel_type: 'Steam' } });
  assert.equal(r.status, 400);
  const msgs = r.body.details.map((d: any) => d.message).join(' | ');
  assert.match(msgs, /Registration number is required/);
  assert.match(msgs, /Fuel type/);

  r = await api('POST', '/assets', { category_id: veh.id, name: 'Unknown field', attributes: { registration_no: 'X', wings: 2 } });
  assert.equal(r.status, 400);

  const reg = 'TEST' + Date.now();
  r = await api('POST', '/assets', {
    category_id: veh.id, name: 'Test pickup', cost: 900000, acquisition_date: '2026-01-05', location_id: locs[0].id,
    attributes: { registration_no: reg, fuel_type: 'Diesel', odometer: 10, insurance_expiry: '2027-01-01', vin: '' },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = r.body;
  assert.match(a.asset_no, /^VEH-\d{5}$/);
  assert.equal(a.qr_code, a.asset_no);
  assert.match(a.rfid_epc, /^[0-9A-F]{24}$/);
  assert.equal(a.attributes.vin, undefined, 'blank values dropped');

  // scan lookup by QR and by RFID
  assert.equal((await api('GET', `/assets/lookup/${a.qr_code}`)).body.id, a.id);
  assert.equal((await api('GET', `/assets/lookup/${a.rfid_epc.toLowerCase()}`)).body.id, a.id);

  // attribute search
  r = await api('GET', `/assets?attr.registration_no=${reg}`);
  assert.equal(r.body.total, 1);

  const emp = users.find((u: any) => u.role !== 'admin') ?? users[0];
  assert.equal((await api('POST', `/assets/${a.id}/assign`, { user_id: emp.id, condition: 'New' })).status, 200);
  assert.equal((await api('POST', `/assets/${a.id}/assign`, { user_id: emp.id })).status, 400, 'cannot assign twice');
  assert.equal((await api('POST', `/assets/${a.id}/status`, { status: 'under_maintenance', notes: 'Service' })).status, 200);
  assert.equal((await api('POST', `/assets/${a.id}/status`, { status: 'in_use' })).status, 200);
  assert.equal((await api('POST', `/assets/${a.id}/transfer`, { location_id: locs.at(-1).id, reason: 'Moved to project' })).status, 200);
  assert.equal((await api('PUT', `/assets/${a.id}`, { attributes: { ...a.attributes, odometer: 2500 } })).status, 200);
  assert.equal((await api('POST', `/assets/${a.id}/return`, { condition: 'Good' })).status, 200);
  assert.equal((await api('POST', `/assets/${a.id}/dispose`, { method: 'sold', date: '2026-11-01', value: 500000 })).status, 200);
  assert.equal((await api('PUT', `/assets/${a.id}`, { name: 'x' })).status, 400, 'disposed is read-only');

  r = await api('GET', `/assets/${a.id}`);
  assert.equal(r.body.status, 'disposed');
  const types = r.body.events.map((e: any) => e.event_type).reverse();
  assert.deepEqual(types, ['registered', 'tagged', 'assigned', 'maintenance_started', 'maintenance_completed', 'transferred', 'updated', 'returned', 'disposed']);
  const upd = r.body.events.find((e: any) => e.event_type === 'updated');
  assert.deepEqual(upd.data.changes['attributes.odometer'], { from: 10, to: 2500 });
  assert.ok(r.body.assignments[0].returned_at);
});

test('template versioning: new required field applies to new assets only', async () => {
  const cats = (await api('GET', '/categories')).body;
  const code = 'T' + String(Date.now()).slice(-8);
  let r = await api('POST', '/categories', {
    code, name: `Test cat ${code}`, number_prefix: code, depreciation_method: 'straight_line', useful_life_months: 12,
    tracking_mode: 'none', fields: [{ key: 'colour', label: 'Colour', type: 'select', options: ['Red', 'Blue'] }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const catId = r.body.id;
  r = await api('POST', '/assets', { category_id: catId, name: 'v1 asset', attributes: { colour: 'Red' } });
  assert.equal(r.status, 201);
  const v1 = r.body;
  assert.equal(v1.template_version, 1);
  r = await api('POST', `/categories/${catId}/template`, { fields: [
    { key: 'colour', label: 'Colour', type: 'select', options: ['Red', 'Blue'] },
    { key: 'weight', label: 'Weight', type: 'number', unit: 'kg', required: true },
  ] });
  assert.equal(r.body.version, 2);
  assert.equal((await api('POST', '/assets', { category_id: catId, name: 'v2 missing', attributes: {} })).status, 400);
  assert.equal((await api('POST', '/assets', { category_id: catId, name: 'v2 ok', attributes: { weight: 3 } })).status, 201);
  assert.equal((await api('GET', `/assets/${v1.id}`)).body.template_version, 1, 'existing asset keeps v1');
  // bad template definitions are rejected
  r = await api('POST', `/categories/${catId}/template`, { fields: [{ key: 'a', label: 'A', type: 'select' }, { key: 'a', label: 'B', type: 'text' }] });
  assert.equal(r.status, 400);
  void cats;
});

test('bulk import validates every row and saves all or none', async () => {
  const cats = (await api('GET', '/categories')).body;
  const hit = cats.find((c: any) => c.code === 'HIT');
  const sn = 'IMP' + Date.now();
  const rows = [
    { name: 'Import laptop 1', device_type: 'Laptop', serial_no: sn + 'A', ram_gb: '16', cost: '85,000', location_code: 'HO-A-3' },
    { name: 'Import laptop 2', device_type: 'Toaster', serial_no: sn + 'B', location_code: 'NOPE' },
  ];
  let r = await api('POST', '/assets/import', { category_id: hit.id, rows });
  assert.equal(r.status, 400);
  assert.equal(r.body.errors.length, 1);
  assert.equal(r.body.errors[0].row, 3);
  assert.equal((await api('GET', `/assets?q=${sn}`)).body.total, 0, 'nothing saved');
  r = await api('POST', '/assets/import', { category_id: hit.id, rows: [rows[0]] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const found = (await api('GET', `/assets?q=${sn}`)).body.rows[0];
  assert.equal(found.attributes.ram_gb, 16);
  assert.equal(Number(found.cost), 85000);
});

test('employees see only their own assets', async () => {
  const r = await api('POST', '/auth/login', { email: 'employee@example.com', password: 'demo12345' }, '');
  if (r.status !== 200) return; // demo data not loaded
  const list = await api('GET', '/assets', undefined, r.body.token);
  assert.ok(list.body.rows.every((a: any) => a.custodian_id === r.body.user.id));
  assert.equal((await api('POST', '/categories', {}, r.body.token)).status, 403);
});

test('dashboard returns totals and expiring items', async () => {
  const r = await api('GET', '/dashboard?days=60');
  assert.equal(r.status, 200);
  assert.ok(r.body.totals.count > 0);
  assert.ok(Array.isArray(r.body.expiring));
});
