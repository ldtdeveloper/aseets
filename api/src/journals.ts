/**
 * Accounting journal for a depreciation run: one balanced entry for the period, with lines per
 * category and cost centre for depreciation, plus disposals (gain or loss) and revaluations that
 * fall inside the period.
 */
import { one, query } from './db.js';
import { notFound } from './errors.js';
import { addDays, atDisposal, financeSettings, loadDepAssets, round2, stateAt, type FinanceSettings } from './depreciation.js';

export interface JournalLine { account: string; cost_center: string | null; debit: number; credit: number; text: string }
export interface Journal { reference: string; posting_date: string; header_text: string; company_code: string; currency: string; lines: JournalLine[] }

const acct = (a: { gl_asset: string | null; gl_accum_dep: string | null; gl_dep_expense: string | null }, s: FinanceSettings) => ({
  asset: a.gl_asset || s.gl.asset, accum: a.gl_accum_dep || s.gl.accum_dep, expense: a.gl_dep_expense || s.gl.dep_expense,
});

export async function runJournal(runId: string): Promise<Journal & { balanced: boolean; total_debit: number; total_credit: number }> {
  const run = await one(`SELECT id, period_start::text, period_end::text, status FROM depreciation_run WHERE id = $1`, [runId]);
  if (!run) throw notFound('Run not found');
  const s = await financeSettings();
  const ref = `DEP-${run.period_start.slice(0, 7)}`;
  const lines = new Map<string, JournalLine>();
  const add = (account: string, cc: string | null, debit: number, credit: number, text: string) => {
    const k = `${account}|${cc ?? ''}|${text}`;
    const l = lines.get(k) ?? { account, cost_center: cc, debit: 0, credit: 0, text };
    l.debit += debit; l.credit += credit;
    lines.set(k, l);
  };

  // depreciation: Dr expense, Cr accumulated depreciation, per category and cost centre
  const entries = await query(`SELECT e.asset_id, e.amount::float AS amount FROM depreciation_entry e WHERE e.run_id = $1`, [run.id]);
  const assets = new Map((await loadDepAssets(`a.id = ANY($1) OR (a.disposed_at BETWEEN $2 AND $3)
    OR a.id IN (SELECT asset_id FROM asset_revaluation WHERE revaluation_date BETWEEN $2 AND $3)`,
    [entries.map((e) => e.asset_id), run.period_start, run.period_end])).map((a) => [a.id, a]));
  for (const e of entries) {
    const a = assets.get(e.asset_id)!;
    const g = acct(a, s);
    const text = `Depreciation ${run.period_start.slice(0, 7)} ${a.category_name}`;
    if (e.amount >= 0) { add(g.expense, a.cost_center, e.amount, 0, text); add(g.accum, a.cost_center, 0, e.amount, text); }
    else { add(g.accum, a.cost_center, -e.amount, 0, `${text} (adjustment)`); add(g.expense, a.cost_center, 0, -e.amount, `${text} (adjustment)`); }
  }

  for (const a of assets.values()) {
    const g = acct(a, s);
    // disposal: remove cost and accumulated depreciation, book the proceeds, gain or loss balances
    if (a.disposed_at && a.disposed_at >= run.period_start && a.disposed_at <= run.period_end) {
      const d = atDisposal(a, s)!;
      const text = `Disposal ${a.asset_no}`;
      if (d.accum) add(g.accum, a.cost_center, d.accum, 0, text);
      if (d.proceeds) add(s.gl.disposal_clearing, null, d.proceeds, 0, text);
      add(g.asset, a.cost_center, 0, d.gross, text);
      if (d.gain_loss > 0) add(s.gl.gain_loss, a.cost_center, 0, d.gain_loss, `${text} gain`);
      if (d.gain_loss < 0) add(s.gl.gain_loss, a.cost_center, -d.gain_loss, 0, `${text} loss`);
    }
    // revaluation (elimination method): accumulated depreciation against cost, then cost to the new value
    for (const r of a.revaluations.filter((x) => x.revaluation_date >= run.period_start && x.revaluation_date <= run.period_end)) {
      const before = stateAt(a, addDays(r.revaluation_date, -1), s);
      const text = `Revaluation ${a.asset_no}`;
      if (before.accum) { add(g.accum, a.cost_center, before.accum, 0, text); add(g.asset, a.cost_center, 0, before.accum, text); }
      const surplus = round2(Number(r.new_value) - before.book);
      if (surplus > 0) { add(g.asset, a.cost_center, surplus, 0, text); add(s.gl.reval_reserve, null, 0, surplus, text); }
      if (surplus < 0) { add(s.gl.reval_loss, a.cost_center, -surplus, 0, text); add(g.asset, a.cost_center, 0, -surplus, text); }
    }
  }

  const out = [...lines.values()].map((l) => ({ ...l, debit: round2(l.debit), credit: round2(l.credit) }))
    // net each line to one side, drop zero lines
    .map((l) => (l.debit >= l.credit ? { ...l, debit: round2(l.debit - l.credit), credit: 0 } : { ...l, credit: round2(l.credit - l.debit), debit: 0 }))
    .filter((l) => l.debit || l.credit)
    .sort((x, y) => x.text.localeCompare(y.text) || (y.debit - x.debit));
  const total_debit = round2(out.reduce((n, l) => n + l.debit, 0));
  const total_credit = round2(out.reduce((n, l) => n + l.credit, 0));
  return {
    reference: ref, posting_date: run.period_end, header_text: `Asset depreciation ${run.period_start.slice(0, 7)}`,
    company_code: s.company_code, currency: s.currency, lines: out, total_debit, total_credit, balanced: Math.abs(total_debit - total_credit) < 0.01,
  };
}

const csvCell = (v: unknown) => {
  const t = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
export const toCsv = (header: string[], rows: unknown[][]) => [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** SAP S/4HANA: one row per line item, as for the "Upload General Ledger Journal Entries" app (map to your template). */
export function sapCsv(j: Journal, documentType = 'SA') {
  return toCsv(['CompanyCode', 'DocumentType', 'DocumentDate', 'PostingDate', 'DocumentReferenceID', 'DocumentHeaderText', 'LineItem',
    'GLAccount', 'DebitCreditCode', 'AmountInTransactionCurrency', 'TransactionCurrency', 'CostCenter', 'ItemText'],
  j.lines.map((l, i) => [j.company_code, documentType, j.posting_date, j.posting_date, j.reference, j.header_text, i + 1, l.account,
    l.debit ? 'S' : 'H', (l.debit || l.credit).toFixed(2), j.currency, l.cost_center ?? '', l.text]));
}

/** ERPNext: Data Import layout for a Journal Entry with its Accounts child table. */
export function erpnextCsv(j: Journal, company: string) {
  return toCsv(['Entry Type', 'Posting Date', 'Company', 'Reference Number', 'User Remark', 'Account (Accounts)', 'Cost Center (Accounts)',
    'Debit (Accounts)', 'Credit (Accounts)'],
  j.lines.map((l, i) => [i ? '' : 'Journal Entry', i ? '' : j.posting_date, i ? '' : company, i ? '' : j.reference, i ? '' : `${j.header_text} [${j.reference}]`,
    l.account, l.cost_center ?? '', l.debit.toFixed(2), l.credit.toFixed(2)]));
}
