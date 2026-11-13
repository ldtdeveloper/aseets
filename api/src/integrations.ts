/**
 * ERP connections: SAP S/4HANA (cloud or on-premise) and ERPNext. Connection details live in
 * app_setting 'integrations' with secrets encrypted. Nothing is ever sent unless an integration is
 * enabled and configured, and only to the URL configured for it.
 */
import crypto from 'node:crypto';
import { one, pool, query } from './db.js';
import { config } from './config.js';
import { runJournal, type Journal } from './journals.js';

export interface SapConfig {
  enabled: boolean; deployment: 'cloud' | 'onprem'; base_url: string; auth: 'basic' | 'oauth2';
  username?: string; password?: string; token_url?: string; client_id?: string; client_secret?: string;
  sap_client?: string; company_code?: string; document_type: string; post_path: string; test_path: string;
}
export interface ErpnextConfig { enabled: boolean; base_url: string; api_key?: string; api_secret?: string; company?: string; submit: boolean }
export interface Integrations { sap: SapConfig; erpnext: ErpnextConfig; auto_post: boolean }

export const DEFAULT_INTEGRATIONS: Integrations = {
  sap: {
    enabled: false, deployment: 'cloud', base_url: '', auth: 'basic', document_type: 'SA',
    // Journal Entry - Post (synchronous SOAP service); the OData read service is used to test the connection
    post_path: '/sap/bc/srt/scs_ext/sap/journalentrycreaterequestconfi',
    test_path: '/sap/opu/odata/sap/API_JOURNALENTRYITEMBASIC_SRV/$metadata',
  },
  erpnext: { enabled: false, base_url: '', submit: false },
  auto_post: false,
};
export const SECRET_KEYS = { sap: ['password', 'client_secret'], erpnext: ['api_secret'] } as const;
export const MASK = '••••••••';

// ---------------------------------------------------------------- secrets at rest

const key = crypto.createHash('sha256').update(`${config.jwtSecret}:integrations`).digest();
export function encrypt(plain: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `enc:v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}
export function decrypt(v?: string) {
  if (!v || !v.startsWith('enc:v1:')) return v;
  const [, , iv, tag, data] = v.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

/** Stored settings, secrets still encrypted. */
export async function integrationsStored(): Promise<Integrations> {
  const v = (await one(`SELECT value FROM app_setting WHERE key = 'integrations'`))?.value ?? {};
  return { ...DEFAULT_INTEGRATIONS, ...v, sap: { ...DEFAULT_INTEGRATIONS.sap, ...(v.sap ?? {}) }, erpnext: { ...DEFAULT_INTEGRATIONS.erpnext, ...(v.erpnext ?? {}) } };
}
/** For the settings screen: secrets replaced by a mask. */
export function masked(i: Integrations) {
  const m = (o: any, keys: readonly string[]) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, keys.includes(k) && v ? MASK : v]));
  return { ...i, sap: m(i.sap, SECRET_KEYS.sap), erpnext: m(i.erpnext, SECRET_KEYS.erpnext) };
}
/** For calling out: secrets decrypted. */
function plain(i: Integrations): Integrations {
  return {
    ...i,
    sap: { ...i.sap, password: decrypt(i.sap.password), client_secret: decrypt(i.sap.client_secret) },
    erpnext: { ...i.erpnext, api_secret: decrypt(i.erpnext.api_secret) },
  };
}

export function configured(target: 'sap' | 'erpnext', i: Integrations): string | null {
  if (target === 'sap') {
    const s = i.sap;
    if (!s.base_url) return 'SAP base URL is not set';
    if (!s.company_code) return 'SAP company code is not set';
    if (s.auth === 'basic' && !(s.username && s.password)) return 'SAP user and password are not set';
    if (s.auth === 'oauth2' && !(s.token_url && s.client_id && s.client_secret)) return 'SAP OAuth token URL, client ID and secret are not set';
    return null;
  }
  const e = i.erpnext;
  if (!e.base_url) return 'ERPNext URL is not set';
  if (!(e.api_key && e.api_secret)) return 'ERPNext API key and secret are not set';
  if (!e.company) return 'ERPNext company is not set';
  return null;
}

// ---------------------------------------------------------------- HTTP

const join = (base: string, path: string) => base.replace(/\/+$/, '') + (path.startsWith('/') ? path : `/${path}`);
async function call(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000), redirect: 'manual' });
  const text = await res.text();
  return { status: res.status, ok: res.ok, text };
}
const short = (t: string) => t.replace(/\s+/g, ' ').slice(0, 300);

async function sapAuthHeader(s: SapConfig) {
  if (s.auth === 'basic') return `Basic ${Buffer.from(`${s.username}:${s.password}`).toString('base64')}`;
  const r = await call(s.token_url!, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${s.client_id}:${s.client_secret}`).toString('base64')}` },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error(`SAP token request failed (HTTP ${r.status}): ${short(r.text)}`);
  const token = JSON.parse(r.text).access_token;
  if (!token) throw new Error('SAP token response has no access_token');
  return `Bearer ${token}`;
}
const sapUrl = (s: SapConfig, path: string) => {
  const u = new URL(join(s.base_url, path));
  if (s.deployment === 'onprem' && s.sap_client) u.searchParams.set('sap-client', s.sap_client);
  return u.toString();
};
const erpHeaders = (e: ErpnextConfig) => ({ authorization: `token ${e.api_key}:${e.api_secret}`, accept: 'application/json', 'content-type': 'application/json' });

// ---------------------------------------------------------------- test connection

export async function testConnection(target: 'sap' | 'erpnext'): Promise<{ ok: boolean; message: string }> {
  const i = plain(await integrationsStored());
  const missing = configured(target, i);
  if (missing) return { ok: false, message: missing };
  try {
    if (target === 'sap') {
      const r = await call(sapUrl(i.sap, i.sap.test_path), { headers: { authorization: await sapAuthHeader(i.sap), accept: 'application/xml' } });
      return r.ok ? { ok: true, message: `Connected to SAP (HTTP ${r.status})` } : { ok: false, message: `SAP answered HTTP ${r.status}: ${short(r.text)}` };
    }
    const r = await call(join(i.erpnext.base_url, '/api/method/frappe.auth.get_logged_user'), { headers: erpHeaders(i.erpnext) });
    if (!r.ok) return { ok: false, message: `ERPNext answered HTTP ${r.status}: ${short(r.text)}` };
    return { ok: true, message: `Connected to ERPNext as ${JSON.parse(r.text).message}` };
  } catch (e: any) {
    return { ok: false, message: `Could not reach ${target === 'sap' ? 'SAP' : 'ERPNext'}: ${e.cause?.message ?? e.message}` };
  }
}

// ---------------------------------------------------------------- posting

const xml = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** SOAP request for the SAP "Journal Entry - Post" service (JournalEntryCreateRequestConfirmation_In). */
export function sapEnvelope(j: Journal, s: SapConfig) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const items = j.lines.map((l) => `
        <Item>
          <GLAccount>${xml(l.account)}</GLAccount>
          <AmountInTransactionCurrency currencyCode="${xml(j.currency)}">${(l.debit ? l.debit : -l.credit).toFixed(2)}</AmountInTransactionCurrency>
          <DebitCreditCode>${l.debit ? 'S' : 'H'}</DebitCreditCode>
          <DocumentItemText>${xml(l.text.slice(0, 50))}</DocumentItemText>${l.cost_center ? `
          <AccountAssignment><CostCenter>${xml(l.cost_center)}</CostCenter></AccountAssignment>` : ''}
        </Item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sfin="http://sap.com/xi/SAPSCORE/SFIN">
  <soapenv:Header/>
  <soapenv:Body>
    <sfin:JournalEntryBulkCreateRequest>
      <MessageHeader><ID>${xml(j.reference)}</ID><CreationDateTime>${now}</CreationDateTime></MessageHeader>
      <JournalEntryCreateRequest>
        <MessageHeader><ID>${xml(j.reference)}-1</ID><CreationDateTime>${now}</CreationDateTime></MessageHeader>
        <JournalEntry>
          <OriginalReferenceDocumentType>BKPFF</OriginalReferenceDocumentType>
          <OriginalReferenceDocument>${xml(j.reference)}</OriginalReferenceDocument>
          <OriginalReferenceDocumentLogicalSystem>ASSETMGR</OriginalReferenceDocumentLogicalSystem>
          <BusinessTransactionType>RFBU</BusinessTransactionType>
          <AccountingDocumentType>${xml(s.document_type || 'SA')}</AccountingDocumentType>
          <DocumentReferenceID>${xml(j.reference)}</DocumentReferenceID>
          <DocumentHeaderText>${xml(j.header_text.slice(0, 25))}</DocumentHeaderText>
          <CreatedByUser>${xml(s.username ?? 'ASSETMGR')}</CreatedByUser>
          <CompanyCode>${xml(s.company_code)}</CompanyCode>
          <DocumentDate>${j.posting_date}</DocumentDate>
          <PostingDate>${j.posting_date}</PostingDate>${items}
        </JournalEntry>
      </JournalEntryCreateRequest>
    </sfin:JournalEntryBulkCreateRequest>
  </soapenv:Body>
</soapenv:Envelope>`;
}

export function erpnextBody(j: Journal, e: ErpnextConfig) {
  return {
    voucher_type: 'Journal Entry', company: e.company, posting_date: j.posting_date,
    user_remark: `${j.header_text} [${j.reference}]`,
    accounts: j.lines.map((l) => ({
      account: l.account, cost_center: l.cost_center || undefined, user_remark: l.text,
      debit_in_account_currency: l.debit, credit_in_account_currency: l.credit,
    })),
    ...(e.submit ? { docstatus: 1 } : {}),
  };
}

async function post(target: 'sap' | 'erpnext', j: Journal, i: Integrations): Promise<string> {
  if (target === 'sap') {
    const r = await call(sapUrl(i.sap, i.sap.post_path), {
      method: 'POST',
      headers: { authorization: await sapAuthHeader(i.sap), 'content-type': 'text/xml; charset=utf-8', accept: 'text/xml' },
      body: sapEnvelope(j, i.sap),
    });
    const doc = r.text.match(/<AccountingDocument>(\w+)<\/AccountingDocument>/)?.[1];
    if (!r.ok || !doc || /<Severity(Code)?>\s*(E|3)\s*</.test(r.text)) {
      const note = r.text.match(/<Note>([^<]+)<\/Note>/)?.[1];
      throw new Error(`SAP rejected the journal (HTTP ${r.status})${note ? `: ${note}` : `: ${short(r.text)}`}`);
    }
    return `SAP document ${doc}`;
  }
  // ERPNext: do not create a second entry if an earlier attempt got through
  const filters = encodeURIComponent(JSON.stringify([['user_remark', 'like', `%[${j.reference}]%`], ['docstatus', '<', 2]]));
  const found = await call(join(i.erpnext.base_url, `/api/resource/Journal%20Entry?filters=${filters}&fields=${encodeURIComponent('["name"]')}`), { headers: erpHeaders(i.erpnext) });
  if (found.ok) {
    const name = JSON.parse(found.text).data?.[0]?.name;
    if (name) return `ERPNext ${name} (already there)`;
  }
  const r = await call(join(i.erpnext.base_url, '/api/resource/Journal%20Entry'), {
    method: 'POST', headers: erpHeaders(i.erpnext), body: JSON.stringify(erpnextBody(j, i.erpnext)),
  });
  if (!r.ok) {
    let msg = short(r.text);
    try { const b = JSON.parse(r.text); msg = b.exception ?? b._server_messages ?? b.message ?? msg; } catch { /* keep text */ }
    throw new Error(`ERPNext rejected the journal (HTTP ${r.status}): ${String(msg).slice(0, 300)}`);
  }
  return `ERPNext ${JSON.parse(r.text).data?.name}`;
}

const MAX_ATTEMPTS = 6;

/** Sends queued journals; failures are retried after 2, 4, 8, 16, 32 minutes, then left as failed. */
export async function processExports() {
  const c = await pool.connect();
  let job: any;
  try {
    await c.query('BEGIN');
    job = (await c.query(`SELECT * FROM journal_export WHERE status = 'queued' AND next_attempt_at <= now()
      ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
    if (job) await c.query(`UPDATE journal_export SET status = 'sending', attempts = attempts + 1, updated_at = now() WHERE id = $1`, [job.id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  if (!job) return false;

  const i = plain(await integrationsStored());
  const attempts = job.attempts + 1;
  try {
    const missing = !i[job.target as 'sap' | 'erpnext'].enabled ? `${job.target === 'sap' ? 'SAP' : 'ERPNext'} integration is switched off` : configured(job.target, i);
    if (missing) throw Object.assign(new Error(missing), { final: true });
    const j = await runJournal(job.run_id);
    if (!j.balanced) throw Object.assign(new Error('Journal does not balance'), { final: true });
    const ref = await post(job.target, j, i);
    await query(`UPDATE journal_export SET status = 'posted', external_ref = $2, last_error = NULL, updated_at = now() WHERE id = $1`, [job.id, ref]);
  } catch (e: any) {
    const final = e.final || attempts >= MAX_ATTEMPTS;
    await query(`UPDATE journal_export SET status = $2, last_error = $3, next_attempt_at = now() + ($4 || ' minutes')::interval, updated_at = now() WHERE id = $1`,
      [job.id, final ? 'failed' : 'queued', e.cause?.message ? `${e.message}: ${e.cause.message}` : e.message, String(2 ** attempts)]);
  }
  return true;
}

/** Work through everything that is due. */
export async function drainExports() {
  // eslint-disable-next-line no-await-in-loop
  for (let n = 0; n < 50 && (await processExports()); n++);
}
