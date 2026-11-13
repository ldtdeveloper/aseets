/**
 * Phase 3: depreciation engine (unit), runs, journals, ERP posting (against local mock servers), revaluation
 * and reports, end to end against DATABASE_URL. Creates its own assets; posted runs are reversed at the end.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http, { type Server } from 'node:http';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { seed } from '../src/seed.js';
import { drainExports } from '../src/integrations.js';
import {
  addMonths, DEFAULT_FINANCE, monthEnd, stateAt, taxBlocks, wdvRate, companySchedule, type DepAsset, type FinanceSettings,
} from '../src/depreciation.js';

let server: Server;
let mock: Server | undefined, mockUrl = '';
let base = '';
let token = '';
const stamp = String(Date.now());
const S: FinanceSettings = DEFAULT_FINANCE;
const near = (a: number, b: number, tol = 0.02, msg?: string) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} ≠ ${b} (±${tol})`);

async function api(method: string, path: string, body?: unknown, tok = token) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* csv */ }
  return { status: res.status, body: parsed, type: res.headers.get('content-type') ?? '' };
}
const login = async (email: string, password: string) => (await api('POST', '/auth/login', { email, password }, '')).body?.token as string | undefined;
const today = () => new Date().toISOString().slice(0, 10);

const asset = (p: Partial<DepAsset>): DepAsset => ({
  id: 'x', asset_no: 'X', name: 'x', status: 'available', category_id: 'c', category_name: 'C', department_id: null, department_name: null,
  cost_center: null, cost: 0, start: null, disposed_at: null, disposal_value: null, method: 'straight_line', life_months: 12,
  salvage_percent: 0, tax_rate: 15, uop_total_units: null, uop_start_reading: null, uop_meter_key: null, revaluations: [], readings: [],
  gl_asset: null, gl_accum_dep: null, gl_dep_expense: null, ...p,
});

before(async () => {
  await seed();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  token = (await login(process.env.ADMIN_EMAIL ?? 'admin@example.com', process.env.ADMIN_PASSWORD ?? 'admin12345'))!;
  assert.ok(token);
  // start from an unlocked book: reverse anything a previous run of these tests left posted
  for (;;) {
    const posted = (await api('GET', '/depreciation/runs')).body.filter((r: any) => r.status === 'posted');
    if (!posted.length) break;
    await api('POST', `/depreciation/runs/${posted[0].id}/reverse`, { reason: 'test reset' });
  }
  await api('PUT', '/settings/integrations', { sap: { enabled: false, deployment: 'cloud', base_url: '', auth: 'basic', document_type: 'SA',
    post_path: '/sap/bc/srt/scs_ext/sap/journalentrycreaterequestconfi', test_path: '/sap/opu/odata/sap/API_JOURNALENTRYITEMBASIC_SRV/$metadata' },
    erpnext: { enabled: false, base_url: '', submit: false }, auto_post: false });
});
after(async () => { mock?.close(); server.close(); await pool.end(); });

// ---------------------------------------------------------------- engine

test('straight line: pro-rata by days, salvage kept, nothing after the useful life', () => {
  const a = asset({ cost: 120000, start: '2025-04-01', life_months: 12 });
  near(stateAt(a, '2025-09-30', S).charged, 120000 * 183 / 365);
  assert.equal(stateAt(a, '2026-03-31', S).book, 0);
  assert.equal(stateAt(a, '2027-03-31', S).charged, 120000);
  const b = asset({ cost: 120000, start: '2025-04-01', life_months: 12, salvage_percent: 5 });
  assert.equal(stateAt(b, '2030-01-01', S).book, 6000);
  assert.equal(stateAt(b, '2025-03-31', S).gross, 0, 'not yet capitalised');
});

test('WDV: Schedule II rate brings cost to the residual value over the life; partial first year by days', () => {
  const r = wdvRate(5, 60);
  near(r, 1 - Math.pow(0.05, 1 / 5), 1e-9);
  const a = asset({ cost: 100000, start: '2025-04-01', method: 'wdv', life_months: 60, salvage_percent: 5 });
  near(stateAt(a, '2026-03-31', S).book, 100000 * (1 - r));
  near(stateAt(a, '2030-03-31', S).book, 5000, 1);
  const b = asset({ cost: 100000, start: '2025-10-01', method: 'wdv', life_months: 60, salvage_percent: 5 });
  near(stateAt(b, '2026-03-31', S).charged, 100000 * r * 182 / 365);
  const rows = companySchedule(b, S, '2027-03-31');
  assert.deepEqual(rows.map((x) => x.fy), ['2025-26', '2026-27']);
  near(rows[1].opening, rows[0].closing);
});

test('pro-rata by months counts the whole first month', () => {
  const a = asset({ cost: 120000, start: '2025-04-20', life_months: 12 });
  assert.ok(stateAt(a, '2025-04-30', { ...S, prorata: 'months' }).charged > stateAt(a, '2025-04-30', S).charged);
  near(stateAt(a, '2026-03-31', { ...S, prorata: 'months' }).book, 0);
});

test('units of production follows the meter; without a meter it falls back to straight line', () => {
  const a = asset({ cost: 110000, start: '2025-04-01', method: 'units_of_production', life_months: 60, uop_meter_key: 'engine_hours',
    uop_total_units: 10000, uop_start_reading: 0, readings: [{ date: '2025-06-30', value: 2000 }] });
  near(stateAt(a, '2025-07-01', S).charged, 22000);
  assert.equal(stateAt(a, '2025-06-01', S).charged, 0);
  const b = asset({ ...a, uop_total_units: null });
  assert.equal(stateAt(b, '2025-07-01', S).method, 'straight_line');
  assert.match(stateAt(b, '2025-07-01', S).warning ?? '', /units of production not set up/);
});

test('disposal stops depreciation and gives gain or loss against book value', () => {
  const a = asset({ cost: 120000, start: '2025-04-01', life_months: 12, disposed_at: '2025-10-01', disposal_value: 70000 });
  const st = stateAt(a, '2026-03-31', S);
  near(st.charged, 120000 * 183 / 365);
  assert.equal(st.book, 0, 'off the books');
  assert.equal(st.in_service, false);
});

test('revaluation: land is carried at the new value; a building is depreciated over its remaining life', () => {
  const land = asset({ cost: 1000000, start: '2015-04-01', method: 'none', life_months: null, revaluations: [{ revaluation_date: '2026-01-01', new_value: 1500000 }] });
  assert.equal(stateAt(land, '2025-12-31', S).book, 1000000);
  assert.equal(stateAt(land, '2026-01-01', S).book, 1500000);
  const bld = asset({ cost: 1200000, start: '2016-04-01', life_months: 240, revaluations: [{ revaluation_date: '2021-04-01', new_value: 1500000 }] });
  near(stateAt(bld, '2021-03-31', S).book, 900000, 200);
  const after = stateAt(bld, '2022-03-31', S);
  assert.equal(after.gross, 1500000);
  near(after.accum, 100000, 100, 'remaining 15 years, days incl. leap years');
  near(after.charged, 400000, 250, 'before + after');
});

test('income tax: block WDV, half rate under 180 days, sale proceeds reduce the block', () => {
  const a = asset({ id: 'a', cost: 100000, start: '2025-05-01', tax_rate: 40 });
  const b = asset({ id: 'b', cost: 50000, start: '2026-01-15', tax_rate: 40 });
  let [row] = taxBlocks([a, b], 2025, S);
  assert.equal(row.additions_full, 100000);
  assert.equal(row.additions_half, 50000);
  assert.equal(row.depreciation, 50000);
  assert.equal(row.closing, 100000);
  [row] = taxBlocks([a, b], 2026, S);
  assert.equal(row.opening, 100000);
  assert.equal(row.depreciation, 40000);
  [row] = taxBlocks([{ ...a, disposed_at: '2026-06-01', disposal_value: 120000 }, b], 2026, S);
  assert.equal(row.short_term_gain, 20000);
  assert.equal(row.closing, 0);
  assert.equal(taxBlocks([asset({ cost: 5, start: '2025-05-01', tax_rate: 0 })], 2025, S).length, 0, 'land is not a block');
});

// ---------------------------------------------------------------- API

async function newAsset(code: string, extra: Record<string, unknown>, attributes: Record<string, unknown>) {
  const cat = (await api('GET', '/categories')).body.find((c: any) => c.code === code);
  const r = await api('POST', '/assets', { category_id: cat.id, name: `Dep test ${code} ${stamp}`, ...extra, attributes });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}
const lastMonth = () => addMonths(`${today().slice(0, 7)}-01`, -1).slice(0, 7);

const received: { path: string; body: string; auth: string }[] = [];

test('monthly run: draft, post, lock, journal, reverse', async () => {
  const start = addMonths(`${today().slice(0, 7)}-01`, -3);
  const laptop = await newAsset('HIT', { cost: 360000, capitalization_date: start, acquisition_date: start }, { device_type: 'Laptop', serial_no: `DEP${stamp}` });
  const period = lastMonth();
  let r = await api('POST', '/depreciation/runs', { period });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const run = r.body;
  assert.equal(run.status, 'draft');
  let d = (await api('GET', `/depreciation/runs/${run.id}`)).body;
  const mine = d.entries.find((e: any) => e.asset_id === laptop.id);
  assert.ok(mine, 'the new laptop is in the run');
  // two months to the end of last month, straight line over 36 months, 5% salvage
  const expected = (await api('GET', `/assets/${laptop.id}/depreciation?as_of=${monthEnd(`${period}-01`)}`)).body.company.charged;
  near(mine.amount, expected);
  assert.ok(d.journal.balanced, 'journal balances');
  assert.ok(d.journal.lines.some((l: any) => l.account === 'Depreciation Expense' && l.debit > 0));

  assert.equal((await api('POST', '/depreciation/runs', { period: '2999-01' })).status, 400, 'future month');
  r = await api('POST', `/depreciation/runs/${run.id}/post`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'posted');
  assert.equal((await api('POST', '/depreciation/runs', { period })).status, 400, 'posted month is locked');
  assert.equal((await api('POST', `/assets/${laptop.id}/dispose`, { method: 'scrapped', date: `${period}-15` })).status, 400, 'no disposal in a locked month');
  assert.equal((await api('DELETE', `/depreciation/runs/${run.id}`)).status, 400, 'posted runs are not deleted');
  near((await api('GET', `/assets/${laptop.id}/depreciation`)).body.posted, mine.amount);

  // exports
  r = await api('GET', `/depreciation/runs/${run.id}/journal?format=sap`);
  assert.match(r.type, /text\/csv/);
  assert.match(r.body, /CompanyCode,DocumentType/);
  r = await api('GET', `/depreciation/runs/${run.id}/journal?format=erpnext`);
  assert.match(r.body, /Account \(Accounts\)/);
  assert.equal((await api('POST', `/depreciation/runs/${run.id}/send`, { target: 'erpnext' })).status, 400, 'integration switched off');

  // ERPNext and SAP, against local stand-ins
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ path: req.url ?? '', body, auth: String(req.headers.authorization) });
      if (req.url?.startsWith('/api/method/frappe.auth.get_logged_user')) return res.end(JSON.stringify({ message: 'accounts@example.com' }));
      if (req.url?.startsWith('/api/resource/Journal%20Entry?')) return res.end(JSON.stringify({ data: [] }));
      if (req.url === '/api/resource/Journal%20Entry') return res.end(JSON.stringify({ data: { name: 'ACC-JV-2026-00042' } }));
      if (req.url?.includes('$metadata')) return res.end('<edmx:Edmx/>');
      if (req.url?.includes('journalentrycreaterequestconfi')) return res.end('<Envelope><AccountingDocument>100000123</AccountingDocument></Envelope>');
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise<void>((ok) => mock!.listen(0, '127.0.0.1', ok));
  mockUrl = `http://127.0.0.1:${(mock!.address() as any).port}`;
  r = await api('PUT', '/settings/integrations', {
    sap: { enabled: true, deployment: 'onprem', base_url: mockUrl, auth: 'basic', username: 'ASSETMGR', password: 'sap-secret', sap_client: '100',
      company_code: '1010', document_type: 'SA', post_path: '/sap/bc/srt/scs_ext/sap/journalentrycreaterequestconfi', test_path: '/sap/opu/odata/sap/API_JOURNALENTRYITEMBASIC_SRV/$metadata' },
    erpnext: { enabled: true, base_url: mockUrl, api_key: 'k1', api_secret: 'erp-secret', company: 'Demo Ltd', submit: false },
    auto_post: false,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.erpnext.api_secret, '••••••••', 'secrets are never sent back');
  assert.equal(r.body.status.erpnext, null);
  // saving again with the mask keeps the stored secret
  assert.equal((await api('PUT', '/settings/integrations', { ...r.body, status: undefined })).status, 200);
  r = await api('POST', '/settings/integrations/erpnext/test');
  assert.deepEqual(r.body, { ok: true, message: 'Connected to ERPNext as accounts@example.com' });
  assert.equal(received.at(-1)!.auth, 'token k1:erp-secret', 'secret kept after re-save');
  assert.equal((await api('POST', '/settings/integrations/sap/test')).body.ok, true);
  assert.match(received.at(-1)!.path, /sap-client=100/);

  assert.equal((await api('POST', `/depreciation/runs/${run.id}/send`, { target: 'erpnext' })).status, 202);
  assert.equal((await api('POST', `/depreciation/runs/${run.id}/send`, { target: 'erpnext' })).status, 400, 'not twice');
  assert.equal((await api('POST', `/depreciation/runs/${run.id}/send`, { target: 'sap' })).status, 202);
  // the send endpoint starts sending in the background; wait for both to settle
  for (let n = 0; n < 50; n++) {
    await drainExports();
    d = (await api('GET', `/depreciation/runs/${run.id}`)).body;
    if (d.exports.every((x: any) => !['queued', 'sending'].includes(x.status))) break;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  const byTarget = Object.fromEntries(d.exports.map((x: any) => [x.target, x]));
  assert.equal(byTarget.erpnext.status, 'posted', byTarget.erpnext.last_error);
  assert.equal(byTarget.erpnext.external_ref, 'ERPNext ACC-JV-2026-00042');
  assert.equal(byTarget.sap.status, 'posted', byTarget.sap.last_error);
  assert.equal(byTarget.sap.external_ref, 'SAP document 100000123');
  const je = JSON.parse(received.find((x) => x.path === '/api/resource/Journal%20Entry')!.body);
  assert.equal(je.company, 'Demo Ltd');
  const dr = je.accounts.reduce((n: number, l: any) => n + l.debit_in_account_currency, 0);
  const cr = je.accounts.reduce((n: number, l: any) => n + l.credit_in_account_currency, 0);
  near(dr, cr, 0.01, 'ERPNext entry balances');
  const soap = received.find((x) => x.path.includes('journalentrycreaterequestconfi'))!.body;
  assert.match(soap, /<CompanyCode>1010<\/CompanyCode>/);
  assert.equal((soap.match(/<Item>/g) ?? []).length, d.journal.lines.length);

  // reverse: unlocks the month, warns that the ERP entries need reversing too
  assert.equal((await api('POST', `/depreciation/runs/${run.id}/reverse`, {})).status, 400, 'needs a reason');
  r = await api('POST', `/depreciation/runs/${run.id}/reverse`, { reason: 'test' });
  assert.equal(r.status, 200);
  assert.match(r.body.warning, /ERPNext/);
  assert.equal((await api('GET', `/assets/${laptop.id}/depreciation`)).body.posted, 0);
  r = await api('POST', '/depreciation/runs', { period });
  assert.equal(r.status, 201, 'month can be run again');
  assert.equal((await api('DELETE', `/depreciation/runs/${r.body.id}`)).status, 200);

  await api('PUT', '/settings/integrations', { sap: { ...DEFAULT_SAP, enabled: false }, erpnext: { enabled: false, base_url: '', submit: false }, auto_post: false });
  mock.close();
  mock = undefined;
});
const DEFAULT_SAP = { deployment: 'cloud', base_url: '', auth: 'basic', document_type: 'SA',
  post_path: '/sap/bc/srt/scs_ext/sap/journalentrycreaterequestconfi', test_path: '/sap/opu/odata/sap/API_JOURNALENTRYITEMBASIC_SRV/$metadata' };

test('disposal books gain or loss; revaluation of land; journal covers both', async () => {
  const start = addMonths(`${today().slice(0, 7)}-01`, -14);
  const pc = await newAsset('HIT', { cost: 120000, capitalization_date: start, acquisition_date: start }, { device_type: 'Desktop', serial_no: `DSP${stamp}` });
  const disposeOn = `${today().slice(0, 7)}-01`;
  const preview = (await api('GET', `/assets/${pc.id}/depreciation?dispose_on=${disposeOn}&value=50000`)).body.preview;
  let r = await api('POST', `/assets/${pc.id}/dispose`, { method: 'sold', date: disposeOn, value: 50000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  near(r.body.gain_loss, preview.gain_loss);
  near(r.body.gain_loss, 50000 - r.body.book_value);
  const dep = (await api('GET', `/assets/${pc.id}/depreciation`)).body;
  assert.equal(dep.company.book, 0);
  near(dep.disposal.gain_loss, r.body.gain_loss);

  const land = await newAsset('LND', { cost: 2000000, capitalization_date: '2015-04-01', acquisition_date: '2015-04-01' },
    { survey_no: `S-${stamp}`, area: 1000, ownership_type: 'Freehold' });
  const laptop = await newAsset('HIT', { cost: 10000, capitalization_date: '2025-01-01' }, { device_type: 'Laptop', serial_no: `RV${stamp}` });
  assert.equal((await api('POST', `/assets/${laptop.id}/revalue`, { date: today(), new_value: 1, reason: 'x' })).status, 400, 'only land and buildings');
  r = await api('POST', `/assets/${land.id}/revalue`, { date: disposeOn, new_value: 3500000, valuer: 'ABC Valuers', reason: 'Fair value as per valuation report' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(Number(r.body.surplus), 1500000);
  assert.equal((await api('GET', `/assets/${land.id}/depreciation`)).body.company.book, 3500000);

  // this month's draft carries the disposal and the revaluation in its journal
  r = await api('POST', '/depreciation/runs', { period: today().slice(0, 7) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const j = (await api('GET', `/depreciation/runs/${r.body.id}/journal`)).body;
  assert.ok(j.balanced, `journal balances ${j.total_debit} / ${j.total_credit}`);
  assert.ok(j.lines.some((l: any) => l.text === `Disposal ${pc.asset_no} gain` || l.text === `Disposal ${pc.asset_no} loss`));
  assert.ok(j.lines.some((l: any) => l.account === 'Revaluation Reserve' && l.credit === 1500000));
  assert.equal((await api('DELETE', `/depreciation/runs/${r.body.id}`)).status, 200);
});

test('reports: fixed asset schedule adds up; tax blocks; asset register; CSV; employees kept out', async () => {
  const r = await api('GET', '/reports/fixed-asset-schedule');
  assert.equal(r.status, 200);
  for (const row of [...r.body.rows, r.body.total]) {
    near(row.gross_close, row.gross_open + row.additions + row.revaluation - row.deletions, 0.05 * Math.max(1, row.assets), `gross ${row.category}`);
    near(row.accum_close, row.accum_open + row.depreciation - row.accum_eliminated - row.accum_on_deletions, 0.05 * Math.max(1, row.assets), `accum ${row.category}`);
    near(row.net_close, row.gross_close - row.accum_close, 0.05 * Math.max(1, row.assets), `net ${row.category}`);
  }
  assert.match((await api('GET', '/reports/fixed-asset-schedule?format=csv')).body, /Gross block opening/);
  const t = await api('GET', '/reports/tax-depreciation');
  assert.ok(t.body.rows.some((x: any) => x.rate === 40));
  const byDept = await api('GET', '/reports/depreciation?group=department');
  assert.equal(byDept.status, 200);
  near(byDept.body.total.depreciation, (await api('GET', '/reports/depreciation?group=category')).body.total.depreciation, 0.05 * byDept.body.total.assets);
  const reg = await api('GET', '/reports/asset-register');
  assert.ok(reg.body.rows.length > 0);
  assert.ok((await api('GET', '/dashboard')).body.totals.net_book_value > 0);

  const emp = await login('employee@example.com', 'demo12345');
  if (emp) {
    assert.equal((await api('GET', '/reports/fixed-asset-schedule', undefined, emp)).status, 403);
    assert.equal((await api('GET', '/settings/integrations', undefined, emp)).status, 403);
  }
});
