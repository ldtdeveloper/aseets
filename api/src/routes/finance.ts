import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { one, query, tx } from '../db.js';
import { can, requireAuth, requireRole } from '../auth.js';
import { badRequest, notFound } from '../errors.js';
import {
  addDays, atDisposal, companySchedule, financeSettings, fyEnd, fyLabel, fyStart, fyYear, loadDepAssets, monthEnd,
  round2, stateAt, taxAssetSchedule, taxBlocks, wdvRate, type DepAsset, type FinanceSettings,
} from '../depreciation.js';
import { erpnextCsv, runJournal, sapCsv, toCsv } from '../journals.js';
import {
  configured, drainExports, encrypt, integrationsStored, masked, MASK, SECRET_KEYS, testConnection,
} from '../integrations.js';
import { addEvent } from './assets.js';
import { notify } from '../notifications.js';

export const financeRouter = Router();
financeRouter.use(requireAuth);

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const today = () => new Date().toISOString().slice(0, 10);
const csv = (res: Response, name: string, body: string) => {
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="${name}"`);
  res.send('﻿' + body); // BOM so Excel reads ₹ and other characters correctly
};

/** End of the latest posted period: nothing on or before it may change the books. */
export async function lockedUntil(): Promise<string | null> {
  return (await one(`SELECT max(period_end)::text AS d FROM depreciation_run WHERE status = 'posted'`))?.d ?? null;
}

// ---------------------------------------------------------------- settings

financeRouter.get('/settings/finance', requireRole(can.viewFinance), async (_req, res) => {
  res.json({ ...(await financeSettings()), locked_until: await lockedUntil() });
});

financeRouter.put('/settings/finance', requireRole(can.manageFinance), async (req, res) => {
  const gl = z.string().trim().min(1).max(80);
  const b = z.object({
    fy_start_month: z.number().int().min(1).max(12),
    prorata: z.enum(['days', 'months']),
    tax_half_rate_days: z.number().int().min(0).max(366),
    company_code: z.string().trim().min(1).max(20),
    currency: z.string().length(3),
    gl: z.object({ asset: gl, accum_dep: gl, dep_expense: gl, gain_loss: gl, disposal_clearing: gl, reval_reserve: gl, reval_loss: gl }),
  }).parse(req.body);
  const posted = await one(`SELECT 1 FROM depreciation_run WHERE status = 'posted' LIMIT 1`);
  const cur = await financeSettings();
  if (posted && (b.fy_start_month !== cur.fy_start_month || b.prorata !== cur.prorata)) {
    throw badRequest('The financial year and pro-rata rule cannot change once depreciation has been posted; reverse the posted runs first');
  }
  await query(`INSERT INTO app_setting (key, value, updated_by) VALUES ('finance', $1, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(b), req.user!.id]);
  res.json(b);
});

/** Categories with their depreciation, tax rate and GL accounts, for the finance settings screen. */
financeRouter.get('/finance/categories', requireRole(can.viewFinance), async (_req, res) => {
  res.json(await query(`SELECT c.id, c.code, c.name, c.parent_id, p.name AS parent_name, c.depreciation_method, c.useful_life_months,
      c.salvage_percent::float, c.tax_rate_percent::float, c.gl_asset, c.gl_accum_dep, c.gl_dep_expense
    FROM asset_category c LEFT JOIN asset_category p ON p.id = c.parent_id ORDER BY COALESCE(p.name, c.name), c.parent_id NULLS FIRST, c.name`));
});

financeRouter.put('/finance/categories/:id', requireRole(can.manageFinance), async (req, res) => {
  const acct = z.string().trim().max(80).nullish().transform((v) => v || null);
  const b = z.object({
    depreciation_method: z.enum(['straight_line', 'wdv', 'units_of_production', 'none']),
    useful_life_months: z.number().int().positive().nullish(),
    salvage_percent: z.number().min(0).max(100),
    tax_rate_percent: z.number().min(0).max(100),
    gl_asset: acct, gl_accum_dep: acct, gl_dep_expense: acct,
  }).parse(req.body);
  if (b.depreciation_method !== 'none' && b.depreciation_method !== 'units_of_production' && !b.useful_life_months) throw badRequest('Give the useful life');
  const c = await one(`UPDATE asset_category SET depreciation_method=$2, useful_life_months=$3, salvage_percent=$4, tax_rate_percent=$5,
      gl_asset=$6, gl_accum_dep=$7, gl_dep_expense=$8 WHERE id=$1 RETURNING id`,
    [req.params.id, b.depreciation_method, b.useful_life_months ?? null, b.salvage_percent, b.tax_rate_percent, b.gl_asset, b.gl_accum_dep, b.gl_dep_expense]);
  if (!c) throw notFound('Category not found');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- integrations

financeRouter.get('/settings/integrations', requireRole(can.manageFinance), async (_req, res) => {
  const i = await integrationsStored();
  res.json({ ...masked(i), status: { sap: configured('sap', i), erpnext: configured('erpnext', i) } });
});

financeRouter.put('/settings/integrations', requireRole(can.manageFinance), async (req, res) => {
  const url = z.string().trim().refine((v) => v === '' || /^https?:\/\/[^\s]+$/i.test(v), 'Use a full http(s):// URL').default('');
  const opt = z.string().trim().max(500).nullish().transform((v) => v || undefined);
  const b = z.object({
    sap: z.object({
      enabled: z.boolean(), deployment: z.enum(['cloud', 'onprem']), base_url: url, auth: z.enum(['basic', 'oauth2']),
      username: opt, password: opt, token_url: opt, client_id: opt, client_secret: opt, sap_client: opt, company_code: opt,
      document_type: z.string().trim().min(1).max(4).default('SA'), post_path: z.string().trim().min(1), test_path: z.string().trim().min(1),
    }),
    erpnext: z.object({ enabled: z.boolean(), base_url: url, api_key: opt, api_secret: opt, company: opt, submit: z.boolean() }),
    auto_post: z.boolean(),
  }).parse(req.body);
  const cur = await integrationsStored();
  // a masked secret means "unchanged"; anything else is a new value and is stored encrypted
  for (const t of ['sap', 'erpnext'] as const) {
    for (const k of SECRET_KEYS[t]) {
      const v = (b[t] as any)[k];
      (b[t] as any)[k] = v === MASK ? (cur[t] as any)[k] : v ? encrypt(v) : undefined;
    }
  }
  await query(`INSERT INTO app_setting (key, value, updated_by) VALUES ('integrations', $1, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(b), req.user!.id]);
  const i = await integrationsStored();
  res.json({ ...masked(i), status: { sap: configured('sap', i), erpnext: configured('erpnext', i) } });
});

/** Calls the configured system (only when the user asks). */
financeRouter.post('/settings/integrations/:target/test', requireRole(can.manageFinance), async (req, res) => {
  const t = String(req.params.target);
  if (t !== 'sap' && t !== 'erpnext') throw notFound();
  res.json(await testConnection(t));
});

// ---------------------------------------------------------------- depreciation runs

const RUN_COLS = `r.*, r.period_start::text AS period_start, r.period_end::text AS period_end, cb.name AS created_by_name,
  pb.name AS posted_by_name, rb.name AS reversed_by_name`;
const RUN_JOINS = `FROM depreciation_run r LEFT JOIN app_user cb ON cb.id = r.created_by LEFT JOIN app_user pb ON pb.id = r.posted_by
  LEFT JOIN app_user rb ON rb.id = r.reversed_by`;

financeRouter.get('/depreciation/runs', requireRole(can.viewFinance), async (_req, res) => {
  res.json(await query(`SELECT ${RUN_COLS},
      (SELECT json_agg(json_build_object('target', x.target, 'status', x.status, 'external_ref', x.external_ref) ORDER BY x.created_at)
        FROM journal_export x WHERE x.run_id = r.id AND x.status <> 'cancelled') AS exports
    ${RUN_JOINS} ORDER BY r.period_start DESC, r.created_at DESC`));
});

/** Charged to the end of the period, minus what posted runs already charged. */
async function computeEntries(periodEnd: string, s: FinanceSettings) {
  const assets = await loadDepAssets(`COALESCE(a.capitalization_date, a.acquisition_date) <= $1 OR a.cost IS NULL`, [periodEnd]);
  const posted = new Map((await query(`SELECT e.asset_id, sum(e.amount)::float AS amount FROM depreciation_entry e
    JOIN depreciation_run r ON r.id = e.run_id WHERE r.status = 'posted' GROUP BY e.asset_id`)).map((r) => [r.asset_id, r.amount]));
  const entries: { asset_id: string; amount: number; accum: number; book: number; method: string }[] = [];
  const warnings: { asset_id: string; asset_no: string; name: string; warning: string }[] = [];
  for (const a of assets) {
    if (!a.cost) {
      if (a.status !== 'disposed') warnings.push({ asset_id: a.id, asset_no: a.asset_no, name: a.name, warning: 'no cost recorded' });
      continue;
    }
    const st = stateAt(a, periodEnd, s);
    if (st.warning && a.status !== 'disposed') warnings.push({ asset_id: a.id, asset_no: a.asset_no, name: a.name, warning: st.warning });
    const amount = round2(st.charged - (posted.get(a.id) ?? 0));
    if (Math.abs(amount) >= 0.01) entries.push({ asset_id: a.id, amount, accum: st.accum, book: st.book, method: st.method });
  }
  return { entries, warnings };
}

async function writeRun(c: import('pg').PoolClient, runId: string, periodEnd: string) {
  const s = await financeSettings();
  const { entries, warnings } = await computeEntries(periodEnd, s);
  await c.query('DELETE FROM depreciation_entry WHERE run_id = $1', [runId]);
  for (const e of entries) {
    await c.query(`INSERT INTO depreciation_entry (run_id, asset_id, amount, accum_after, book_after, method) VALUES ($1,$2,$3,$4,$5,$6)`,
      [runId, e.asset_id, e.amount, e.accum, e.book, e.method]);
  }
  await c.query(`UPDATE depreciation_run SET total = $2, asset_count = $3, warnings = $4 WHERE id = $1`,
    [runId, round2(entries.reduce((n, e) => n + e.amount, 0)), entries.length, JSON.stringify(warnings)]);
}

/** Calculate (or recalculate) the draft run for a month. */
financeRouter.post('/depreciation/runs', requireRole(can.manageFinance), async (req, res) => {
  const { period } = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM') }).parse(req.body);
  const start = `${period}-01`, end = monthEnd(start);
  if (start > today()) throw badRequest('That month has not started yet');
  const locked = await lockedUntil();
  if (locked && start <= locked) throw badRequest(`Depreciation is posted up to ${locked}; choose a later month or reverse the latest run`);
  const run = await tx(async (c) => {
    await c.query(`DELETE FROM depreciation_run WHERE period_start = $1 AND status = 'draft'`, [start]);
    const r = (await c.query(`INSERT INTO depreciation_run (period_start, period_end, created_by) VALUES ($1,$2,$3) RETURNING id`, [start, end, req.user!.id])).rows[0];
    await writeRun(c, r.id, end);
    return r;
  });
  res.status(201).json(await one(`SELECT ${RUN_COLS} ${RUN_JOINS} WHERE r.id = $1`, [run.id]));
});

financeRouter.get('/depreciation/runs/:id', requireRole(can.viewFinance), async (req, res) => {
  const run = await one(`SELECT ${RUN_COLS} ${RUN_JOINS} WHERE r.id = $1`, [req.params.id]);
  if (!run) throw notFound('Run not found');
  const [entries, byCategory, exports, journal] = await Promise.all([
    query(`SELECT e.*, e.amount::float, e.accum_after::float, e.book_after::float, a.asset_no, a.name, c.name AS category_name, d.cost_center
      FROM depreciation_entry e JOIN asset a ON a.id = e.asset_id JOIN asset_category c ON c.id = a.category_id
      LEFT JOIN department d ON d.id = a.department_id WHERE e.run_id = $1 ORDER BY c.name, a.asset_no`, [run.id]),
    query(`SELECT c.name AS category_name, count(*)::int AS assets, sum(e.amount)::float AS amount FROM depreciation_entry e
      JOIN asset a ON a.id = e.asset_id JOIN asset_category c ON c.id = a.category_id WHERE e.run_id = $1 GROUP BY c.name ORDER BY amount DESC`, [run.id]),
    query(`SELECT x.*, u.name AS created_by_name FROM journal_export x LEFT JOIN app_user u ON u.id = x.created_by WHERE x.run_id = $1 ORDER BY x.created_at DESC`, [run.id]),
    runJournal(run.id),
  ]);
  res.json({ ...run, entries, by_category: byCategory, exports, journal });
});

financeRouter.delete('/depreciation/runs/:id', requireRole(can.manageFinance), async (req, res) => {
  const r = await one(`DELETE FROM depreciation_run WHERE id = $1 AND status = 'draft' RETURNING id`, [req.params.id]);
  if (!r) throw badRequest('Only a draft run can be deleted');
  res.json({ ok: true });
});

/** Recalculates the draft and locks it. Periods are posted in order. */
financeRouter.post('/depreciation/runs/:id/post', requireRole(can.manageFinance), async (req, res) => {
  await tx(async (c) => {
    await c.query('LOCK TABLE depreciation_run IN SHARE ROW EXCLUSIVE MODE');
    const run = (await c.query(`SELECT *, period_end::text AS period_end FROM depreciation_run WHERE id = $1`, [req.params.id])).rows[0];
    if (!run) throw notFound('Run not found');
    if (run.status !== 'draft') throw badRequest(`This run is ${run.status}`);
    const later = (await c.query(`SELECT 1 FROM depreciation_run WHERE status = 'posted' AND period_start >= $1`, [run.period_start])).rowCount;
    if (later) throw badRequest('A later or the same month is already posted');
    await writeRun(c, run.id, run.period_end);
    await c.query(`UPDATE depreciation_run SET status = 'posted', posted_by = $2, posted_at = now() WHERE id = $1`, [run.id, req.user!.id]);
    const r = (await c.query(`SELECT to_char(period_start, 'Mon YYYY') AS label, total::float FROM depreciation_run WHERE id = $1`, [run.id])).rows[0];
    await notify(c, { type: 'depreciation_posted', title: `Depreciation for ${r.label} posted`, body: `₹${Math.round(r.total).toLocaleString('en-IN')} by ${req.user!.name}`,
      link: '/depreciation', roles: ['finance', 'admin'], except: req.user!.id, dedupe: `dep-posted:${run.id}` });
  });
  // send to the ERP straight away when that is switched on
  const i = await integrationsStored();
  if (i.auto_post) {
    for (const t of ['sap', 'erpnext'] as const) {
      if (i[t].enabled && !configured(t, i)) {
        await query(`INSERT INTO journal_export (run_id, target, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [req.params.id, t, req.user!.id]);
      }
    }
    drainExports().catch((e) => console.error('journal export failed', e));
  }
  res.json(await one(`SELECT ${RUN_COLS} ${RUN_JOINS} WHERE r.id = $1`, [req.params.id]));
});

/** Undo the latest posted run; its entries stop counting and the month can be run again. */
financeRouter.post('/depreciation/runs/:id/reverse', requireRole(can.manageFinance), async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(1, 'Give a reason') }).parse(req.body);
  const warning = await tx(async (c) => {
    const run = (await c.query(`SELECT * FROM depreciation_run WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!run) throw notFound('Run not found');
    if (run.status !== 'posted') throw badRequest('Only a posted run can be reversed');
    const later = (await c.query(`SELECT 1 FROM depreciation_run WHERE status = 'posted' AND period_start > $1`, [run.period_start])).rowCount;
    if (later) throw badRequest('Reverse the later months first');
    await c.query(`UPDATE depreciation_run SET status = 'reversed', reversed_by = $2, reversed_at = now(), reverse_reason = $3 WHERE id = $1`, [run.id, req.user!.id, reason]);
    await c.query(`UPDATE journal_export SET status = 'cancelled', updated_at = now() WHERE run_id = $1 AND status IN ('queued','failed')`, [run.id]);
    const sent = (await c.query(`SELECT target, external_ref FROM journal_export WHERE run_id = $1 AND status = 'posted'`, [run.id])).rows;
    return sent.length ? `Already posted to ${sent.map((x) => `${x.target === 'sap' ? 'SAP' : 'ERPNext'} (${x.external_ref})`).join(', ')}: reverse that entry in the ERP too.` : null;
  });
  res.json({ ok: true, warning });
});

financeRouter.get('/depreciation/runs/:id/journal', requireRole(can.viewFinance), async (req, res) => {
  const j = await runJournal(String(req.params.id));
  const f = String(req.query.format ?? 'json');
  const i = await integrationsStored();
  if (f === 'sap') return csv(res, `${j.reference}-sap.csv`, sapCsv(j, i.sap.document_type));
  if (f === 'erpnext') return csv(res, `${j.reference}-erpnext.csv`, erpnextCsv(j, i.erpnext.company ?? j.company_code));
  if (f === 'csv') return csv(res, `${j.reference}.csv`, toCsv(['Reference', 'Posting date', 'Account', 'Cost centre', 'Debit', 'Credit', 'Text'],
    j.lines.map((l) => [j.reference, j.posting_date, l.account, l.cost_center ?? '', l.debit.toFixed(2), l.credit.toFixed(2), l.text])));
  res.json(j);
});

/** Queue the run's journal for SAP or ERPNext. */
financeRouter.post('/depreciation/runs/:id/send', requireRole(can.manageFinance), async (req, res) => {
  const { target } = z.object({ target: z.enum(['sap', 'erpnext']) }).parse(req.body);
  const run = await one(`SELECT status FROM depreciation_run WHERE id = $1`, [req.params.id]);
  if (!run) throw notFound('Run not found');
  if (run.status !== 'posted') throw badRequest('Post the run before sending its journal');
  const i = await integrationsStored();
  if (!i[target].enabled) throw badRequest(`Switch on the ${target === 'sap' ? 'SAP' : 'ERPNext'} integration first (Settings › Integrations)`);
  const missing = configured(target, i);
  if (missing) throw badRequest(missing);
  const j = await runJournal(String(req.params.id));
  if (!j.balanced) throw badRequest('The journal does not balance');
  if (!j.lines.length) throw badRequest('Nothing to post for this month');
  const x = await one(`INSERT INTO journal_export (run_id, target, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`,
    [req.params.id, target, req.user!.id]);
  if (!x) throw badRequest('This journal is already queued or posted there');
  drainExports().catch((e) => console.error('journal export failed', e));
  res.status(202).json(x);
});

/** Try a failed send again now. */
financeRouter.post('/journal-exports/:id/retry', requireRole(can.manageFinance), async (req, res) => {
  const x = await one(`UPDATE journal_export SET status = 'queued', next_attempt_at = now(), attempts = 0, updated_at = now()
    WHERE id = $1 AND status = 'failed' RETURNING id`, [req.params.id]);
  if (!x) throw badRequest('Only a failed send can be retried');
  drainExports().catch((e) => console.error('journal export failed', e));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- one asset

async function depAsset(req: Request, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Asset not found');
  const [a] = await loadDepAssets('a.id = $1', [id]);
  if (!a) throw notFound('Asset not found');
  return a;
}

financeRouter.get('/assets/:id/depreciation', requireRole(can.viewFinance), async (req, res) => {
  const a = await depAsset(req, String(req.params.id));
  const s = await financeSettings();
  const asOf = typeof req.query.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.as_of) ? req.query.as_of : today();
  const [entries, revaluations] = await Promise.all([
    query(`SELECT e.amount::float, e.book_after::float, r.period_start::text, r.status FROM depreciation_entry e
      JOIN depreciation_run r ON r.id = e.run_id WHERE e.asset_id = $1 AND r.status = 'posted' ORDER BY r.period_start DESC`, [a.id]),
    query(`SELECT v.*, v.revaluation_date::text, v.new_value::float, v.surplus::float, v.book_before::float, v.gross_before::float,
        v.accum_before::float, u.name AS created_by_name
      FROM asset_revaluation v LEFT JOIN app_user u ON u.id = v.created_by WHERE v.asset_id = $1 ORDER BY v.revaluation_date`, [a.id]),
  ]);
  // what a disposal on a given date would mean, for the dispose dialog
  const preview = typeof req.query.dispose_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dispose_on)
    ? atDisposal({ ...a, disposed_at: req.query.dispose_on, disposal_value: Number(req.query.value ?? 0) }, s) : null;
  res.json({
    as_of: asOf,
    method: a.method, life_months: a.life_months, salvage_percent: a.salvage_percent, tax_rate: a.tax_rate,
    wdv_rate: a.method === 'wdv' && a.life_months ? round2(wdvRate(a.salvage_percent, a.life_months) * 100) : null,
    uop: a.method === 'units_of_production' ? { meter_key: a.uop_meter_key, total_units: a.uop_total_units, start_reading: a.uop_start_reading } : null,
    company: stateAt(a, asOf, s),
    posted: round2(entries.reduce((n: number, e: any) => n + e.amount, 0)),
    disposal: atDisposal(a, s),
    company_schedule: companySchedule(a, s, asOf),
    tax_schedule: taxAssetSchedule(a, s, asOf),
    entries, revaluations, preview,
    can_revalue: (await one(`SELECT tracking_mode FROM asset_category WHERE id = $1`, [a.category_id]))?.tracking_mode === 'property',
    locked_until: await lockedUntil(),
  });
});

/** Land and buildings: carry at a new (fair) value from a date. */
financeRouter.post('/assets/:id/revalue', requireRole(can.manageFinance), async (req, res) => {
  const b = z.object({ date, new_value: z.number().nonnegative(), valuer: z.string().nullish(), reason: z.string().trim().min(1, 'Give the basis of the valuation') }).parse(req.body);
  const a = await depAsset(req, String(req.params.id));
  const cat = await one(`SELECT tracking_mode FROM asset_category WHERE id = $1`, [a.category_id]);
  if (cat?.tracking_mode !== 'property') throw badRequest('Only land and buildings are revalued');
  if (a.status === 'disposed') throw badRequest('This asset has been disposed');
  if (!a.start || b.date <= a.start) throw badRequest('The revaluation date must be after the asset was capitalised');
  if (b.date > today()) throw badRequest('The revaluation date cannot be in the future');
  const locked = await lockedUntil();
  if (locked && b.date <= locked) throw badRequest(`Depreciation is posted up to ${locked}; date the revaluation after that`);
  const s = await financeSettings();
  const before = stateAt(a, addDays(b.date, -1), s);
  const surplus = round2(b.new_value - before.book);
  const row = await tx(async (c) => {
    const r = (await c.query(`INSERT INTO asset_revaluation (asset_id, revaluation_date, gross_before, accum_before, book_before, new_value, surplus,
        valuer, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [a.id, b.date, before.gross, before.accum, before.book, b.new_value, surplus, b.valuer ?? null, b.reason, req.user!.id])).rows[0];
    await addEvent(c, a.id, 'revalued', req.user!.id, { date: b.date, book_value: before.book, new_value: b.new_value, surplus, reason: b.reason });
    return r;
  });
  res.status(201).json(row);
});

// ---------------------------------------------------------------- reports

/** Period from ?fy=2026 (financial year) or ?from=&to=. */
async function period(req: Request) {
  const s = await financeSettings();
  const q = req.query as Record<string, string>;
  if (q.from && q.to) {
    date.parse(q.from); date.parse(q.to);
    if (q.from > q.to) throw badRequest('"From" is after "to"');
    return { s, from: q.from, to: q.to, label: `${q.from} to ${q.to}` };
  }
  const y = q.fy ? Number(q.fy) : fyYear(today(), s.fy_start_month);
  if (!Number.isInteger(y) || y < 1950 || y > 2200) throw badRequest('Bad financial year');
  return { s, from: fyStart(y, s.fy_start_month), to: fyEnd(y, s.fy_start_month), label: `FY ${fyLabel(y, s.fy_start_month)}` };
}

/** The fixed asset schedule movement of one asset over a period. */
function movement(a: DepAsset, from: string, to: string, s: FinanceSettings) {
  const open = stateAt(a, addDays(from, -1), s), close = stateAt(a, to, s);
  const added = !!a.start && a.start >= from && a.start <= to;
  const disposed = !!a.disposed_at && a.disposed_at >= from && a.disposed_at <= to;
  const d = disposed ? atDisposal(a, s)! : null;
  let revalGross = 0, revalEliminated = 0, revalSurplus = 0;
  for (const r of a.revaluations.filter((x) => x.revaluation_date >= from && x.revaluation_date <= to)) {
    const before = stateAt(a, addDays(r.revaluation_date, -1), s);
    revalGross += Number(r.new_value) - before.gross;
    revalEliminated += before.accum;
    revalSurplus += Number(r.new_value) - before.book;
  }
  return {
    gross_open: open.gross, additions: added ? a.cost : 0, revaluation: round2(revalGross), deletions: d ? d.gross : 0, gross_close: close.gross,
    accum_open: open.accum, depreciation: round2(close.charged - open.charged), accum_eliminated: round2(revalEliminated),
    accum_on_deletions: d ? d.accum : 0, accum_close: close.accum,
    net_open: open.book, net_close: close.book, revaluation_surplus: round2(revalSurplus),
    proceeds: d ? d.proceeds : 0, gain_loss: d ? d.gain_loss : 0,
  };
}
type Movement = ReturnType<typeof movement>;
const MOVEMENT_KEYS: (keyof Movement)[] = ['gross_open', 'additions', 'revaluation', 'deletions', 'gross_close', 'accum_open', 'depreciation',
  'accum_eliminated', 'accum_on_deletions', 'accum_close', 'net_open', 'net_close', 'revaluation_surplus', 'proceeds', 'gain_loss'];
const sumRows = (rows: Partial<Movement>[]) => Object.fromEntries(MOVEMENT_KEYS.map((k) => [k, round2(rows.reduce((n, r) => n + Number(r[k] ?? 0), 0))])) as Movement;

const SCHEDULE_COLS: [keyof Movement, string][] = [
  ['gross_open', 'Gross block opening'], ['additions', 'Additions'], ['revaluation', 'Revaluation'], ['deletions', 'Deletions'], ['gross_close', 'Gross block closing'],
  ['accum_open', 'Accumulated depreciation opening'], ['depreciation', 'Depreciation for the period'], ['accum_eliminated', 'Eliminated on revaluation'],
  ['accum_on_deletions', 'On deletions'], ['accum_close', 'Accumulated depreciation closing'], ['net_open', 'Net block opening'], ['net_close', 'Net block closing'],
];

/** Fixed asset schedule (as in the notes to the balance sheet): one row per category. */
financeRouter.get('/reports/fixed-asset-schedule', requireRole(can.viewFinance), async (req, res) => {
  const { s, from, to, label } = await period(req);
  const assets = (await loadDepAssets(`COALESCE(a.capitalization_date, a.acquisition_date) <= $1
    AND (a.disposed_at IS NULL OR a.disposed_at >= $2) AND a.cost > 0`, [to, from]));
  const groups = new Map<string, Movement[]>();
  for (const a of assets) groups.set(a.category_name, [...(groups.get(a.category_name) ?? []), movement(a, from, to, s)]);
  const rows = [...groups.entries()].map(([category, ms]) => ({ category, assets: ms.length, ...sumRows(ms) })).sort((x, y) => x.category.localeCompare(y.category));
  const total = { category: 'Total', assets: assets.length, ...sumRows(rows) };
  if (req.query.format === 'csv') {
    return csv(res, `fixed-asset-schedule-${from}-${to}.csv`, toCsv(['Category', 'Assets', ...SCHEDULE_COLS.map((c) => c[1])],
      [...rows, total].map((r: any) => [r.category, r.assets, ...SCHEDULE_COLS.map((c) => r[c[0]].toFixed(2))])));
  }
  res.json({ from, to, label, rows, total });
});

/** Depreciation for a period by category, department or cost centre. */
financeRouter.get('/reports/depreciation', requireRole(can.viewFinance), async (req, res) => {
  const { s, from, to, label } = await period(req);
  const by = String(req.query.group ?? 'category');
  if (!['category', 'department', 'cost_center'].includes(by)) throw badRequest('Group by category, department or cost_center');
  const assets = await loadDepAssets(`COALESCE(a.capitalization_date, a.acquisition_date) <= $1 AND (a.disposed_at IS NULL OR a.disposed_at >= $2)`, [to, from]);
  const groups = new Map<string, { group: string; assets: number; depreciation: number; net_close: number }>();
  for (const a of assets) {
    const m = movement(a, from, to, s);
    if (!m.depreciation && !m.net_close) continue;
    const key = by === 'category' ? a.category_name : by === 'department' ? a.department_name ?? '(no department)' : a.cost_center ?? '(no cost centre)';
    const g = groups.get(key) ?? { group: key, assets: 0, depreciation: 0, net_close: 0 };
    g.assets++; g.depreciation = round2(g.depreciation + m.depreciation); g.net_close = round2(g.net_close + m.net_close);
    groups.set(key, g);
  }
  const rows = [...groups.values()].sort((x, y) => y.depreciation - x.depreciation);
  const total = { group: 'Total', assets: rows.reduce((n, r) => n + r.assets, 0), depreciation: round2(rows.reduce((n, r) => n + r.depreciation, 0)), net_close: round2(rows.reduce((n, r) => n + r.net_close, 0)) };
  if (req.query.format === 'csv') {
    const name = { category: 'Category', department: 'Department', cost_center: 'Cost centre' }[by]!;
    return csv(res, `depreciation-by-${by}-${from}-${to}.csv`, toCsv([name, 'Assets', 'Depreciation', 'Net block at end'],
      [...rows, total].map((r) => [r.group, r.assets, r.depreciation.toFixed(2), r.net_close.toFixed(2)])));
  }
  res.json({ from, to, label, group: by, rows, total });
});

/** Every asset with its cost, accumulated depreciation and book value on a date. */
financeRouter.get('/reports/asset-register', requireRole(can.viewFinance), async (req, res) => {
  const s = await financeSettings();
  const asOf = typeof req.query.as_of === 'string' ? date.parse(req.query.as_of) : today();
  const assets = await loadDepAssets(`COALESCE(a.capitalization_date, a.acquisition_date) <= $1 AND (a.disposed_at IS NULL OR a.disposed_at > $1)`, [asOf]);
  const rows = assets.map((a) => {
    const st = stateAt(a, asOf, s);
    return { id: a.id, asset_no: a.asset_no, name: a.name, category: a.category_name, department: a.department_name, cost_center: a.cost_center,
      capitalised: a.start, method: st.method, cost: a.cost, gross: st.gross, accum: st.accum, book: st.book, warning: st.warning ?? null };
  });
  if (req.query.format === 'csv') {
    return csv(res, `asset-register-${asOf}.csv`, toCsv(['Asset no.', 'Name', 'Category', 'Department', 'Cost centre', 'Capitalised', 'Method', 'Cost',
      'Gross (incl. revaluation)', 'Accumulated depreciation', 'Book value'],
    rows.map((r) => [r.asset_no, r.name, r.category, r.department ?? '', r.cost_center ?? '', r.capitalised ?? '', r.method, r.cost.toFixed(2),
      r.gross.toFixed(2), r.accum.toFixed(2), r.book.toFixed(2)])));
  }
  res.json({ as_of: asOf, rows, total: { cost: round2(rows.reduce((n, r) => n + r.cost, 0)), gross: round2(rows.reduce((n, r) => n + r.gross, 0)),
    accum: round2(rows.reduce((n, r) => n + r.accum, 0)), book: round2(rows.reduce((n, r) => n + r.book, 0)) } });
});

/** Income Tax depreciation by block for a financial year. */
financeRouter.get('/reports/tax-depreciation', requireRole(can.viewFinance), async (req, res) => {
  const s = await financeSettings();
  const y = req.query.fy ? Number(req.query.fy) : fyYear(today(), s.fy_start_month);
  if (!Number.isInteger(y) || y < 1950 || y > 2200) throw badRequest('Bad financial year');
  const assets = await loadDepAssets(`a.cost > 0 AND COALESCE(a.capitalization_date, a.acquisition_date) <= $1`, [fyEnd(y, s.fy_start_month)]);
  const rows = taxBlocks(assets, y, s);
  const keys = ['opening', 'additions_full', 'additions_half', 'deletions', 'depreciation', 'closing', 'short_term_gain', 'short_term_loss'] as const;
  const total = Object.fromEntries(keys.map((k) => [k, round2(rows.reduce((n, r) => n + r[k], 0))]));
  if (req.query.format === 'csv') {
    return csv(res, `tax-depreciation-FY${fyLabel(y, s.fy_start_month)}.csv`, toCsv(['Block (rate %)', 'Opening WDV', `Additions (${s.tax_half_rate_days}+ days)`,
      `Additions (under ${s.tax_half_rate_days} days)`, 'Sale proceeds', 'Depreciation', 'Closing WDV', 'Short-term capital gain', 'Short-term capital loss'],
    [...rows.map((r) => [`${r.rate}%`, ...keys.map((k) => r[k].toFixed(2))]), ['Total', ...keys.map((k) => (total[k] as number).toFixed(2))]]));
  }
  res.json({ fy: y, label: `FY ${fyLabel(y, s.fy_start_month)}`, half_rate_days: s.tax_half_rate_days, rows, total });
});
