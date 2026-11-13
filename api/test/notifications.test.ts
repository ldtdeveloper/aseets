/**
 * Notifications: scanner (service due, expiries) with de-duplication, event hooks (work orders, requests),
 * preferences, the bell summary, and the e-mail pipeline (pointed at a closed local port, so nothing is sent).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { seed } from '../src/seed.js';
import { DEFAULT_SMTP, scanNotifications, sendPendingEmails, clearSmtpCache } from '../src/notifications.js';

let server: Server;
let base = '';
let token = '';
const stamp = String(Date.now());

async function api(method: string, path: string, body?: unknown, tok = token) {
  const res = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const login = async (email: string, password: string) => (await api('POST', '/auth/login', { email, password }, '')).body?.token as string;
const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

let seq = 0;
async function newUser(role: string) {
  const email = `${role}${stamp}-${++seq}@example.com`;
  const r = await api('POST', '/users', { email, name: `${role} ${stamp}`, role, password: 'pass12345' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const tok = await login(email, 'pass12345');
  return { id: r.body.id as string, token: tok };
}
const mine = async (tok: string, q = '') => (await api('GET', `/notifications?page_size=200${q}`, undefined, tok)).body;

before(async () => {
  await seed();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  token = await login(process.env.ADMIN_EMAIL ?? 'admin@example.com', process.env.ADMIN_PASSWORD ?? 'admin12345');
  await api('PUT', '/settings/smtp', DEFAULT_SMTP);
});
after(async () => {
  await api('PUT', '/settings/smtp', DEFAULT_SMTP);
  server.close();
  await pool.end();
});

test('service due and expiries are notified once, to the right people', async () => {
  const tech = await newUser('technician');
  const mgr = await newUser('maintenance_manager');
  const veh = (await api('GET', '/categories')).body.find((c: any) => c.code === 'VEH');
  const truck = (await api('POST', '/assets', { category_id: veh.id, name: `Notify truck ${stamp}`,
    attributes: { registration_no: `NT${stamp}`, odometer: 1000, insurance_expiry: inDays(5) } })).body;
  const plan = (await api('POST', '/maintenance-plans', { asset_ids: [truck.id], name: 'Oil service', interval_value: 6, interval_unit: 'month',
    next_due_date: inDays(3), lead_days: 7, assigned_to: tech.id })).body[0];
  assert.ok(plan);

  const first = await scanNotifications();
  assert.ok(first > 0);
  assert.equal(await scanNotifications(), 0, 'nothing twice');

  const t = await mine(tech.token);
  assert.ok(t.rows.some((n: any) => n.type === 'service_due' && n.title.includes(truck.asset_no) && n.link === `/assets/${truck.id}`), 'assigned technician told');
  const m = await mine(mgr.token);
  assert.ok(m.rows.some((n: any) => n.type === 'service_due' && n.title.includes(truck.asset_no)), 'maintenance manager told');
  // insurance in 5 days: the 7-day stage, to asset managers / admins, not to the technician
  const admin = await mine(token);
  const ins = admin.rows.filter((n: any) => n.type === 'expiring' && n.title.includes(truck.asset_no));
  assert.equal(ins.length, 1);
  assert.match(ins[0].title, /: Insurance expires in 5 days$/);
  assert.equal(ins[0].severity, 'warning');
  assert.ok(!t.rows.some((n: any) => n.type === 'expiring' && n.title.includes(truck.asset_no)));
});

test('work orders, requests and preferences', async () => {
  const tech = await newUser('technician');
  const mgr = await newUser('maintenance_manager');
  const emp = await newUser('employee');
  const hit = (await api('GET', '/categories')).body.find((c: any) => c.code === 'HIT');
  const laptop = (await api('POST', '/assets', { category_id: hit.id, name: `Notify laptop ${stamp}`, attributes: { device_type: 'Laptop', serial_no: `NL${stamp}` } })).body;

  // assigned to the employee: they are told; the admin who did it is not
  assert.equal((await api('POST', `/assets/${laptop.id}/assign`, { user_id: emp.id, expected_return: inDays(30) })).status, 200);
  assert.ok((await mine(emp.token)).rows.some((n: any) => n.type === 'asset_assigned' && n.title.includes(laptop.asset_no)));

  // the employee raises a request: maintenance managers are told
  const req = (await api('POST', '/work-orders', { asset_id: laptop.id, title: `Keyboard ${stamp}` }, emp.token)).body;
  assert.equal(req.status, 'requested');
  assert.ok((await mine(mgr.token)).rows.some((n: any) => n.type === 'maintenance_requested' && n.link === `/work-orders/${req.id}`));
  assert.ok(!(await mine(emp.token)).rows.some((n: any) => n.type === 'maintenance_requested'), 'not the person who raised it');

  // accepted and assigned: the technician is told; completed: the employee is told
  assert.equal((await api('POST', `/work-orders/${req.id}/accept`, { assigned_to: tech.id }, mgr.token)).status, 200);
  assert.ok((await mine(tech.token)).rows.some((n: any) => n.type === 'work_order_assigned' && n.link === `/work-orders/${req.id}`));
  await api('POST', `/work-orders/${req.id}/start`, {}, tech.token);
  await api('POST', `/work-orders/${req.id}/complete`, { resolution: 'Replaced keyboard' }, tech.token);
  assert.ok((await mine(emp.token)).rows.some((n: any) => n.type === 'work_order_completed' && n.body === 'Replaced keyboard'));

  // the bell: unread count, mark one read, then all
  let s = (await api('GET', '/notifications/summary', undefined, tech.token)).body;
  assert.ok(s.unread >= 1 && s.latest.length >= 1);
  await api('POST', '/notifications/read', { ids: [s.latest[0].id] }, tech.token);
  assert.equal((await api('GET', '/notifications/summary', undefined, tech.token)).body.unread, s.unread - 1);
  await api('POST', '/notifications/read', { all: true }, tech.token);
  assert.equal((await api('GET', '/notifications/summary', undefined, tech.token)).body.unread, 0);
  // nobody can mark someone else's
  assert.equal((await api('POST', '/notifications/read', { ids: [s.latest[0].id], unread: true }, emp.token)).body.updated, 0);

  // switched off in-app: no new ones of that type
  const prefs = (await api('GET', '/notifications/preferences', undefined, tech.token)).body;
  assert.ok(prefs.types.length >= 10);
  assert.equal(prefs.email_available, false);
  assert.equal((await api('PUT', '/notifications/preferences', { types: [{ type: 'work_order_assigned', in_app: false, email: false }] }, tech.token)).status, 200);
  const wo = (await api('POST', '/work-orders', { asset_id: laptop.id, title: `Battery ${stamp}`, assigned_to: tech.id }, mgr.token)).body;
  assert.ok(!(await mine(tech.token)).rows.some((n: any) => n.link === `/work-orders/${wo.id}`));
  assert.equal((await api('PUT', '/notifications/preferences', { types: [{ type: 'nonsense', in_app: true, email: true }] }, tech.token)).status, 400);
});

test('e-mail copies only when SMTP is set up; failures are recorded', async () => {
  const r = await api('PUT', '/settings/smtp', { enabled: true, host: '127.0.0.1', port: 1, secure: false, username: 'u', password: 'secret',
    from_name: 'Parisampat', from_email: 'noreply@example.com', app_url: 'http://localhost:8081' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.password, '••••••••');
  assert.equal(r.body.ready, true);
  clearSmtpCache();
  const mgr = await newUser('maintenance_manager');
  const hit = (await api('GET', '/categories')).body.find((c: any) => c.code === 'HIT');
  const pc = (await api('POST', '/assets', { category_id: hit.id, name: `Mail pc ${stamp}`, attributes: { device_type: 'Desktop', serial_no: `MP${stamp}` } })).body;
  const emp = await newUser('employee');
  await api('POST', `/assets/${pc.id}/assign`, { user_id: emp.id });
  await api('POST', '/work-orders', { asset_id: pc.id, title: `No display ${stamp}` }, emp.token);
  const n = (await mine(mgr.token)).rows.find((x: any) => x.type === 'maintenance_requested');
  assert.equal(n.email_status, 'pending', 'wanted by default for requests');
  await sendPendingEmails(500);
  assert.equal((await mine(mgr.token)).rows.find((x: any) => x.id === n.id).email_status, 'failed', 'closed port: recorded as failed');
  assert.equal((await api('GET', '/settings/smtp', undefined, emp.token)).status, 403);
  await api('PUT', '/settings/smtp', DEFAULT_SMTP);
  clearSmtpCache();
});
