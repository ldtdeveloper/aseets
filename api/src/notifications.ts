/**
 * Notifications: one row per person per event, de-duplicated by key, shown in the app and (when SMTP is
 * set up and the person wants it) e-mailed. Events come from hooks in the routes (work order assigned,
 * request raised, asset assigned, GPS alert …) and from `scanNotifications`, which the scheduler runs
 * (service due, expiries, overdue work and returns, depreciation, failed ERP postings).
 */
import type pg from 'pg';
import nodemailer from 'nodemailer';
import { one, pool, query } from './db.js';
import type { Role } from './auth.js';
import { decrypt } from './integrations.js';
import type { FieldSpec } from './templates.js';

export const TYPES = {
  service_due:           { label: 'Service due', email: true, group: 'Maintenance' },
  service_overdue:       { label: 'Service overdue', email: true, group: 'Maintenance' },
  work_order_assigned:   { label: 'Work order assigned to me', email: true, group: 'Maintenance' },
  work_order_overdue:    { label: 'Work order overdue', email: true, group: 'Maintenance' },
  maintenance_requested: { label: 'Maintenance request to review', email: true, group: 'Maintenance' },
  work_order_completed:  { label: 'My request completed', email: false, group: 'Maintenance' },
  request_rejected:      { label: 'My request rejected', email: false, group: 'Maintenance' },
  expiring:              { label: 'Expiring soon (insurance, permits, warranty …)', email: true, group: 'Compliance' },
  expired:               { label: 'Expired or overdue', email: true, group: 'Compliance' },
  asset_assigned:        { label: 'Asset assigned to me', email: true, group: 'Assets' },
  asset_returned:        { label: 'Asset returned', email: false, group: 'Assets' },
  return_overdue:        { label: 'Asset return overdue', email: true, group: 'Assets' },
  gps_alert:             { label: 'GPS alerts (speed, geofence, offline, out of hours)', email: false, group: 'GPS' },
  depreciation_ready:    { label: 'Depreciation to calculate or post', email: true, group: 'Finance' },
  depreciation_posted:   { label: 'Depreciation posted', email: false, group: 'Finance' },
  journal_failed:        { label: 'Journal posting to ERP failed', email: true, group: 'Finance' },
} as const;
export type NotificationType = keyof typeof TYPES;

export interface Notice {
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  severity?: 'info' | 'warning' | 'critical';
  /** Same key → the same person is told only once. */
  dedupe?: string;
  users?: (string | null | undefined)[];
  roles?: Role[];
  /** Usually the person who did the thing: they need not be told. */
  except?: string | null;
}

// ---------------------------------------------------------------- SMTP settings

export interface SmtpSettings {
  enabled: boolean; host: string; port: number; secure: boolean; username?: string; password?: string;
  from_name: string; from_email: string; app_url: string;
}
export const DEFAULT_SMTP: SmtpSettings = { enabled: false, host: '', port: 587, secure: false, from_name: 'Parisampat', from_email: '', app_url: '' };
let smtpCache: { at: number; s: SmtpSettings } | null = null;
export const clearSmtpCache = () => { smtpCache = null; };
export async function smtpSettings(): Promise<SmtpSettings> {
  if (smtpCache && Date.now() - smtpCache.at < 60000) return smtpCache.s;
  const s = { ...DEFAULT_SMTP, ...((await one(`SELECT value FROM app_setting WHERE key = 'smtp'`))?.value ?? {}) };
  smtpCache = { at: Date.now(), s };
  return s;
}
export const smtpReady = (s: SmtpSettings) => s.enabled && !!s.host && !!s.from_email;

// ---------------------------------------------------------------- creating notifications

/**
 * Tell the given users and everyone active in the given roles, respecting their preferences.
 * Pass the transaction's client to make it part of the same change.
 */
export async function notify(c: pg.PoolClient | null, n: Notice) {
  const q = async (sql: string, p: unknown[]) => (c ? (await c.query(sql, p)).rows : await query(sql, p));
  const ids = [...new Set((n.users ?? []).filter(Boolean) as string[])];
  const recipients = await q(`SELECT u.id, COALESCE(p.in_app, true) AS in_app, COALESCE(p.email, $3) AS email
    FROM app_user u LEFT JOIN notification_pref p ON p.user_id = u.id AND p.type = $4
    WHERE u.active AND (u.id = ANY($1::uuid[]) OR u.role = ANY($2::text[]))`, [ids, n.roles ?? [], TYPES[n.type].email, n.type]);
  const mail = smtpReady(await smtpSettings());
  let created = 0;
  for (const r of recipients) {
    if (r.id === n.except || (!r.in_app && !(mail && r.email))) continue;
    const row = await q(`INSERT INTO notification (user_id, type, severity, title, body, link, dedupe_key, email_status, read_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $9 THEN NULL ELSE now() END)
      ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING id`,
      [r.id, n.type, n.severity ?? 'info', n.title, n.body ?? null, n.link ?? null, n.dedupe ?? null, mail && r.email ? 'pending' : null, r.in_app]);
    created += row.length;
  }
  return created;
}

// ---------------------------------------------------------------- scanner

const today = () => new Date().toISOString().slice(0, 10);
const daysUntil = (d: string) => Math.round((Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - Date.UTC(+today().slice(0, 4), +today().slice(5, 7) - 1, +today().slice(8, 10))) / 864e5);
const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** Extra roles by category: vehicles to the fleet manager, IT to the IT admin. */
const roleFor = (code: string | null): Role[] => (code?.startsWith('VEH') ? ['fleet_manager'] : code === 'HIT' || code === 'SIT' ? ['it_admin'] : []);

/** Finds events that are due now and notifies (each only once). Safe to run as often as you like. */
export async function scanNotifications() {
  let n = 0;

  // service due / overdue from maintenance plans
  const plans = await query(`SELECT p.id, p.name, p.assigned_to, p.next_due_date::text, p.next_due_meter::float, p.meter_key, a.id AS asset_id, a.asset_no, a.name AS asset_name,
      COALESCE(pc.code, c.code) AS cat, (a.attributes->>p.meter_key)::float AS meter,
      CASE WHEN p.next_due_date < current_date OR (p.meter_key IS NOT NULL AND (a.attributes->>p.meter_key)::numeric >= p.next_due_meter) THEN 'overdue'
        WHEN p.next_due_date <= current_date + p.lead_days OR (p.meter_key IS NOT NULL AND (a.attributes->>p.meter_key)::numeric >= p.next_due_meter - p.meter_lead) THEN 'due' END AS state
    FROM maintenance_plan p JOIN asset a ON a.id = p.asset_id JOIN asset_category c ON c.id = a.category_id LEFT JOIN asset_category pc ON pc.id = c.parent_id
    WHERE p.active AND a.status NOT IN ('disposed','lost')`);
  for (const p of plans.filter((x) => x.state)) {
    const when = [p.next_due_date && fmt(p.next_due_date), p.next_due_meter && `at ${Math.round(p.next_due_meter).toLocaleString('en-IN')} ${p.meter_key.replace(/_/g, ' ')}`].filter(Boolean).join(' or ');
    n += await notify(null, {
      type: p.state === 'overdue' ? 'service_overdue' : 'service_due', severity: p.state === 'overdue' ? 'warning' : 'info',
      title: `${p.state === 'overdue' ? 'Service overdue' : 'Service due'}: ${p.asset_no} ${p.name}`,
      body: `${p.asset_name} · due ${when}${p.meter !== null && p.meter_key ? ` (now ${Math.round(p.meter).toLocaleString('en-IN')})` : ''}`,
      link: `/assets/${p.asset_id}`, users: [p.assigned_to], roles: ['maintenance_manager', ...roleFor(p.cat)],
      dedupe: `plan:${p.id}:${p.next_due_date}:${p.next_due_meter}:${p.state}`,
    });
  }

  // work orders past their due date
  for (const w of await query(`SELECT w.id, w.wo_no, w.title, w.due_date::text, w.assigned_to, a.asset_no FROM work_order w JOIN asset a ON a.id = w.asset_id
      WHERE w.due_date < current_date AND w.status IN ('open','in_progress','on_hold')`)) {
    n += await notify(null, { type: 'work_order_overdue', severity: 'warning', title: `${w.wo_no} is overdue`, body: `${w.title} · ${w.asset_no} · was due ${fmt(w.due_date)}`,
      link: `/work-orders/${w.id}`, users: [w.assigned_to], roles: ['maintenance_manager'], dedupe: `wo-overdue:${w.id}:${w.due_date}` });
  }

  // requests still waiting after two days: a reminder (the first notice goes out when the request is raised)
  for (const w of await query(`SELECT w.id, w.wo_no, w.title, a.asset_no FROM work_order w JOIN asset a ON a.id = w.asset_id
      WHERE w.status = 'requested' AND w.created_at < now() - interval '2 days'`)) {
    n += await notify(null, { type: 'maintenance_requested', severity: 'warning', title: `Request ${w.wo_no} still waiting for review`, body: `${w.title} · ${w.asset_no}`,
      link: `/work-orders/${w.id}`, roles: ['maintenance_manager'], dedupe: `request-reminder:${w.id}` });
  }

  // compliance: template expiry fields, warranties and documents, at 30 and 7 days, on the day, and once overdue
  const templates = await query<{ fields: FieldSpec[] }>(`SELECT DISTINCT ON (category_id) fields FROM attribute_template ORDER BY category_id, version DESC`);
  const labels = new Map<string, string>();
  for (const t of templates) for (const f of t.fields) if (f.expiry) labels.set(f.key, f.label);
  const assetCols = `a.id AS asset_id, a.asset_no, a.name, a.custodian_id, COALESCE(pc.code, c.code) AS cat`;
  const assetJoin = `JOIN asset_category c ON c.id = a.category_id LEFT JOIN asset_category pc ON pc.id = c.parent_id`;
  const items: any[] = [];
  if (labels.size) {
    items.push(...(await query(`SELECT ${assetCols}, k.key, (a.attributes->>k.key)::date::text AS due
        FROM asset a ${assetJoin} CROSS JOIN unnest($1::text[]) AS k(key)
        WHERE a.status <> 'disposed' AND a.attributes ? k.key AND a.attributes->>k.key ~ '^\\d{4}-\\d{2}-\\d{2}$'
          AND (a.attributes->>k.key)::date <= current_date + 30`, [[...labels.keys()]]))
      .map((r) => ({ ...r, what: labels.get(r.key) ?? r.key, id: `attr:${r.key}` })));
  }
  items.push(...(await query(`SELECT ${assetCols}, a.warranty_expiry::text AS due FROM asset a ${assetJoin}
      WHERE a.status <> 'disposed' AND a.warranty_expiry BETWEEN current_date - 30 AND current_date + 30`))
    .map((r) => ({ ...r, what: 'Warranty', id: 'warranty' })));
  items.push(...(await query(`SELECT ${assetCols}, d.expiry_date::text AS due, d.doc_type, d.id AS doc_id
      FROM document d JOIN asset a ON a.id = d.asset_id ${assetJoin} WHERE a.status <> 'disposed' AND d.expiry_date <= current_date + 30`))
    .map((r) => ({ ...r, what: `Document: ${String(r.doc_type).replace(/_/g, ' ')}`, id: `doc:${r.doc_id}` })));
  for (const it of items) {
    const d = daysUntil(it.due);
    const stage = d < 0 ? 'overdue' : d === 0 ? 'today' : d <= 7 ? '7' : d <= 30 ? '30' : null;
    if (!stage) continue;
    const expired = d <= 0;
    // "Insurance expiry" → "Insurance expires …"; "Statutory inspection due" → "Statutory inspection overdue …"
    const thing = String(it.what).replace(/\s+(expiry date|expiry|due date|due)$/i, '').replace(/\s*\/\s*$/, '');
    const lapses = /expir|warranty|document|insurance|licen|permit|certificate|noc|amc|lease|renewal/i.test(it.what);
    const days = (k: number) => `${k} day${k === 1 ? '' : 's'}`;
    const when = d < 0 ? (lapses ? `expired ${days(-d)} ago` : `overdue by ${days(-d)}`)
      : d === 0 ? (lapses ? 'expires today' : 'due today') : (lapses ? `expires in ${days(d)}` : `due in ${days(d)}`);
    n += await notify(null, {
      type: expired ? 'expired' : 'expiring', severity: d < 0 ? 'critical' : d <= 7 ? 'warning' : 'info',
      title: `${it.asset_no}: ${thing} ${when}`,
      body: `${it.name} · ${fmt(it.due)}`, link: `/assets/${it.asset_id}`,
      users: [it.custodian_id], roles: ['admin', 'asset_manager', ...roleFor(it.cat)],
      dedupe: `expiry:${it.asset_id}:${it.id}:${it.due}:${stage}`,
    });
  }

  // assets not back by their expected return date
  for (const r of await query(`SELECT s.id, s.expected_return::text, s.assignee_user_id, a.id AS asset_id, a.asset_no, a.name, u.name AS holder
      FROM assignment s JOIN asset a ON a.id = s.asset_id LEFT JOIN app_user u ON u.id = s.assignee_user_id
      WHERE s.returned_at IS NULL AND s.expected_return < current_date AND a.status = 'in_use'`)) {
    n += await notify(null, { type: 'return_overdue', severity: 'warning', title: `Return overdue: ${r.asset_no}`, body: `${r.name}${r.holder ? ` · with ${r.holder}` : ''} · was due back ${fmt(r.expected_return)}`,
      link: `/assets/${r.asset_id}`, users: [r.assignee_user_id], roles: ['asset_manager'], dedupe: `return:${r.id}` });
  }

  // depreciation: drafts waiting to be posted, and last month not run yet
  for (const r of await query(`SELECT id, to_char(period_start, 'Mon YYYY') AS label, total::float FROM depreciation_run WHERE status = 'draft'`)) {
    n += await notify(null, { type: 'depreciation_ready', title: `Depreciation for ${r.label} is ready to post`, body: `Draft of ₹${Math.round(r.total).toLocaleString('en-IN')}; check it and post.`,
      link: '/depreciation', roles: ['finance'], dedupe: `dep-draft:${r.id}` });
  }
  const last = await one(`SELECT to_char(date_trunc('month', current_date) - interval '1 month', 'YYYY-MM') AS p, to_char(date_trunc('month', current_date) - interval '1 month', 'Mon YYYY') AS label`);
  const ran = await one(`SELECT 1 FROM depreciation_run WHERE to_char(period_start, 'YYYY-MM') = $1 AND status <> 'reversed'`, [last.p]);
  const anyAssets = await one(`SELECT 1 FROM asset WHERE cost > 0 LIMIT 1`);
  if (!ran && anyAssets) {
    n += await notify(null, { type: 'depreciation_ready', title: `Depreciation for ${last.label} has not been run`, body: 'Calculate the month, check the draft and post it.',
      link: '/depreciation', roles: ['finance'], dedupe: `dep-due:${last.p}` });
  }

  // ERP postings that gave up
  for (const x of await query(`SELECT x.id, x.target, x.last_error, to_char(r.period_start, 'Mon YYYY') AS label FROM journal_export x
      JOIN depreciation_run r ON r.id = x.run_id WHERE x.status = 'failed'`)) {
    n += await notify(null, { type: 'journal_failed', severity: 'critical', title: `Journal for ${x.label} was not posted to ${x.target === 'sap' ? 'SAP' : 'ERPNext'}`,
      body: String(x.last_error ?? '').slice(0, 300), link: '/depreciation', roles: ['finance', 'admin'], dedupe: `journal-failed:${x.id}` });
  }
  return n;
}

// ---------------------------------------------------------------- e-mail

/** Sends pending e-mail copies. Does nothing unless SMTP is switched on and complete. */
export async function sendPendingEmails(limit = 50) {
  const s = await smtpSettings();
  if (!smtpReady(s)) return 0;
  const rows = await query(`SELECT n.*, u.email, u.name AS user_name FROM notification n JOIN app_user u ON u.id = n.user_id
    WHERE n.email_status = 'pending' ORDER BY n.created_at LIMIT $1`, [limit]);
  if (!rows.length) return 0;
  const transport = mailer(s);
  let sent = 0;
  for (const r of rows) {
    try {
      await transport.sendMail(message(s, r.email, r.title, r.body, r.link));
      await query(`UPDATE notification SET email_status = 'sent', emailed_at = now(), email_error = NULL WHERE id = $1`, [r.id]);
      sent++;
    } catch (e: any) {
      await query(`UPDATE notification SET email_status = 'failed', email_error = $2 WHERE id = $1`, [r.id, String(e.message).slice(0, 500)]);
    }
  }
  return sent;
}

export function mailer(s: SmtpSettings) {
  return nodemailer.createTransport({
    host: s.host, port: s.port, secure: s.secure,
    auth: s.username ? { user: s.username, pass: decrypt(s.password) } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
  });
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function message(s: SmtpSettings, to: string, title: string, body?: string | null, link?: string | null) {
  const url = link && s.app_url ? s.app_url.replace(/\/+$/, '') + link : null;
  return {
    from: { name: s.from_name || 'Parisampat', address: s.from_email }, to, subject: title,
    text: [title, body, url && `Open: ${url}`, '', '— Parisampat'].filter((x) => x !== null && x !== undefined).join('\n'),
    html: `<div style="font-family:Arial,sans-serif;max-width:560px">
      <div style="background:#1F2A6B;color:#fff;padding:12px 16px;border-radius:8px 8px 0 0;font-weight:bold">Parisampat</div>
      <div style="border:1px solid #e5e5e5;border-top:3px solid #F28C28;padding:16px;border-radius:0 0 8px 8px">
        <p style="font-size:16px;font-weight:bold;color:#1F2A6B;margin:0 0 8px">${esc(title)}</p>
        ${body ? `<p style="color:#444;margin:0 0 16px">${esc(body)}</p>` : ''}
        ${url ? `<a href="${esc(url)}" style="background:#1F2A6B;color:#fff;padding:8px 14px;border-radius:6px;text-decoration:none">Open in Parisampat</a>` : ''}
        <p style="color:#888;font-size:12px;margin:16px 0 0">Change which notifications you get under Notifications › Settings.</p>
      </div></div>`,
  };
}
