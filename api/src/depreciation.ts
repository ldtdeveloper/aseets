/**
 * Depreciation engine. Pure functions: everything is computed from an asset's cost, dates, method and
 * revaluations, so any date can be asked about and a monthly run simply posts "charged to date minus
 * already posted". Two books:
 *  - company (Companies Act, Schedule II): straight line, WDV or units of production, pro-rata by days
 *    (or by months), revaluation by the elimination method (Ind AS 16);
 *  - income tax: block of assets, WDV at the block rate, half rate when put to use for less than
 *    180 days in the year, sale proceeds reduce the block.
 */
import { query } from './db.js';

export type Method = 'straight_line' | 'wdv' | 'units_of_production' | 'none';

export interface FinanceSettings {
  fy_start_month: number;           // 4 = April
  prorata: 'days' | 'months';
  tax_half_rate_days: number;       // 180
  company_code: string;
  currency: string;
  gl: Record<'asset' | 'accum_dep' | 'dep_expense' | 'gain_loss' | 'disposal_clearing' | 'reval_reserve' | 'reval_loss', string>;
}

export const DEFAULT_FINANCE: FinanceSettings = {
  fy_start_month: 4,
  prorata: 'days',
  tax_half_rate_days: 180,
  company_code: '1000',
  currency: 'INR',
  gl: {
    asset: 'Fixed Assets', accum_dep: 'Accumulated Depreciation', dep_expense: 'Depreciation Expense',
    gain_loss: 'Gain or Loss on Disposal of Assets', disposal_clearing: 'Asset Disposal Clearing',
    reval_reserve: 'Revaluation Reserve', reval_loss: 'Revaluation Loss',
  },
};

export interface Revaluation { revaluation_date: string; new_value: number }
export interface Reading { date: string; value: number }

export interface DepAsset {
  id: string; asset_no: string; name: string; status: string;
  category_id: string; category_name: string; department_id: string | null; department_name: string | null; cost_center: string | null;
  cost: number; start: string | null;          // capitalisation (put-to-use) date
  disposed_at: string | null; disposal_value: number | null;
  method: Method; life_months: number | null; salvage_percent: number; tax_rate: number;
  uop_total_units: number | null; uop_start_reading: number | null; uop_meter_key: string | null;
  revaluations: Revaluation[]; readings: Reading[];
  gl_asset: string | null; gl_accum_dep: string | null; gl_dep_expense: string | null;
}

// ---------------------------------------------------------------- dates (YYYY-MM-DD, UTC days)

export const dayNo = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
export const fromDayNo = (n: number) => new Date(n * 864e5).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => fromDayNo(dayNo(d) + n);
export function addMonths(d: string, n: number) {
  const [y, m, day] = d.split('-').map(Number);
  const months = m - 1 + n;
  const y2 = y + Math.floor(months / 12), m2 = ((months % 12) + 12) % 12;
  const last = new Date(Date.UTC(y2, m2 + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y2, m2, Math.min(day, last))).toISOString().slice(0, 10);
}
export const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
export const monthEnd = (d: string) => addDays(addMonths(monthStart(d), 1), -1);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Start year of the financial year containing `d` (FY 2026-27 → 2026 when it starts in April). */
export function fyYear(d: string, startMonth: number) {
  const y = +d.slice(0, 4), m = +d.slice(5, 7);
  return m >= startMonth ? y : y - 1;
}
export const fyStart = (year: number, startMonth: number) => `${year}-${String(startMonth).padStart(2, '0')}-01`;
export const fyEnd = (year: number, startMonth: number) => addDays(addMonths(fyStart(year, startMonth), 12), -1);
export const fyLabel = (year: number, startMonth: number) => (startMonth === 1 ? String(year) : `${year}-${String((year + 1) % 100).padStart(2, '0')}`);

// ---------------------------------------------------------------- company book

/** First and last day the asset is depreciated, per the pro-rata convention. */
function window(a: DepAsset, s: FinanceSettings) {
  if (!a.start) return null;
  const first = s.prorata === 'months' ? monthStart(a.start) : a.start;
  // used until the day before disposal (or, by months, until the end of the month before)
  const last = a.disposed_at ? (s.prorata === 'months' ? addDays(monthStart(a.disposed_at), -1) : addDays(a.disposed_at, -1)) : null;
  return { first, last };
}

const salvageOf = (a: DepAsset, base: number) => (base * a.salvage_percent) / 100;
/** Schedule II WDV rate: the rate that brings cost down to the residual value over the useful life. */
export function wdvRate(salvagePercent: number, lifeMonths: number) {
  return 1 - Math.pow(Math.max(salvagePercent, 1) / 100, 12 / lifeMonths);
}

function unitsAt(a: DepAsset, d: string): number {
  let v = a.uop_start_reading ?? 0;
  for (const r of a.readings) if (r.date <= d) v = Math.max(v, r.value);
  return v;
}

/** The method actually used: units of production needs its meter set up, otherwise straight line. */
export function effectiveMethod(a: DepAsset): { method: Method; warning?: string } {
  if (a.method === 'none' || !a.cost) return { method: 'none' };
  if (!a.life_months && a.method !== 'units_of_production') return { method: 'none', warning: 'no useful life set' };
  if (a.method === 'units_of_production' && !(a.uop_total_units && a.uop_meter_key)) {
    return a.life_months ? { method: 'straight_line', warning: 'units of production not set up (meter and total units); straight line used' }
      : { method: 'none', warning: 'units of production not set up' };
  }
  return { method: a.method };
}

interface Segment { start: string; end: string | null; base: number; first: boolean } // end exclusive

function segments(a: DepAsset, first: string): Segment[] {
  const revs = [...a.revaluations].filter((r) => r.revaluation_date > first).sort((x, y) => x.revaluation_date.localeCompare(y.revaluation_date));
  const segs: Segment[] = [{ start: first, end: null, base: a.cost, first: true }];
  for (const r of revs) {
    segs[segs.length - 1].end = r.revaluation_date;
    segs.push({ start: r.revaluation_date, end: null, base: Number(r.new_value), first: false });
  }
  return segs;
}

/** Depreciation charged within one segment from its start to day `d` (inclusive). */
function chargeInSegment(a: DepAsset, seg: Segment, d: string, method: Method, lifeEnd: string | null, s: FinanceSettings): number {
  if (d < seg.start) return 0;
  const base = seg.base, salvage = salvageOf(a, base), depreciable = Math.max(0, base - salvage);
  if (method === 'none' || depreciable <= 0) return 0;
  if (method === 'straight_line') {
    if (!lifeEnd) return 0;
    const total = dayNo(lifeEnd) - dayNo(seg.start);
    if (total <= 0) return 0;
    return depreciable * Math.min(1, (dayNo(d) - dayNo(seg.start) + 1) / total);
  }
  if (method === 'wdv') {
    const r = wdvRate(a.salvage_percent, a.life_months!);
    let opening = base, total = 0;
    for (let y = fyYear(seg.start, s.fy_start_month); fyStart(y, s.fy_start_month) <= d; y++) {
      const fs = fyStart(y, s.fy_start_month), fe = fyEnd(y, s.fy_start_month);
      const ws = seg.start > fs ? seg.start : fs, we = d < fe ? d : fe;
      const daysInYear = dayNo(fe) - dayNo(fs) + 1;
      const dep = Math.min(opening - salvage, opening * r * ((dayNo(we) - dayNo(ws) + 1) / daysInYear));
      if (dep <= 0) break;
      total += dep;
      opening -= dep;
    }
    return Math.min(total, depreciable);
  }
  // units of production: units used in this segment over the units left when it started
  const startUnits = seg.first ? (a.uop_start_reading ?? 0) : unitsAt(a, addDays(seg.start, -1));
  const left = a.uop_total_units! - (startUnits - (a.uop_start_reading ?? 0));
  if (left <= 0) return 0;
  return depreciable * Math.min(1, Math.max(0, unitsAt(a, d) - startUnits) / left);
}

export interface BookState {
  gross: number;        // carrying amount before depreciation: cost, or the latest revalued amount
  accum: number;        // accumulated depreciation since cost / the latest revaluation
  book: number;         // gross − accum
  charged: number;      // all depreciation charged to profit and loss since capitalisation
  method: Method;
  in_service: boolean;  // capitalised and not disposed at that date
  warning?: string;
}

/** Company-book position at the end of day `d`. */
export function stateAt(a: DepAsset, d: string, s: FinanceSettings): BookState {
  const { method, warning } = effectiveMethod(a);
  const w = window(a, s);
  const empty = { gross: 0, accum: 0, book: 0, charged: 0, method, in_service: false, warning: warning ?? (a.start ? undefined : 'no capitalisation date') };
  if (!w || d < w.first) return empty;
  const upto = w.last && w.last < d ? w.last : d;
  const lifeEnd = a.life_months ? addMonths(w.first, a.life_months) : null;
  const segs = segments(a, w.first);
  let charged = 0, current = segs[0], currentAccum = 0;
  for (const seg of segs) {
    if (seg.start > upto) break;
    const segLast = seg.end && addDays(seg.end, -1) < upto ? addDays(seg.end, -1) : upto;
    const c = upto < seg.start ? 0 : chargeInSegment(a, seg, segLast, method, lifeEnd, s);
    charged += c;
    current = seg;
    currentAccum = c;
  }
  if (a.disposed_at && d >= a.disposed_at) {
    return { gross: 0, accum: 0, book: 0, charged: round2(charged), method, in_service: false, warning };
  }
  return { gross: round2(current.base), accum: round2(currentAccum), book: round2(current.base - currentAccum), charged: round2(charged), method, in_service: true, warning };
}

/** Position just before disposal, for gain or loss. */
export function atDisposal(a: DepAsset, s: FinanceSettings) {
  if (!a.disposed_at) return null;
  const st = stateAt(a, addDays(a.disposed_at, -1), s);
  const proceeds = Number(a.disposal_value ?? 0);
  return { gross: st.gross, accum: st.accum, book: st.book, proceeds, gain_loss: round2(proceeds - st.book) };
}

/** Year-by-year company schedule for the asset page. */
export function companySchedule(a: DepAsset, s: FinanceSettings, until: string) {
  if (!a.start || !a.cost) return [];
  const rows = [];
  const lastYear = fyYear(a.disposed_at && a.disposed_at < until ? a.disposed_at : until, s.fy_start_month);
  for (let y = fyYear(a.start, s.fy_start_month); y <= lastYear; y++) {
    const before = stateAt(a, addDays(fyStart(y, s.fy_start_month), -1), s);
    const end = fyEnd(y, s.fy_start_month);
    const after = stateAt(a, end < until ? end : until, s);
    const revs = a.revaluations.filter((r) => r.revaluation_date >= fyStart(y, s.fy_start_month) && r.revaluation_date <= end);
    rows.push({
      fy: fyLabel(y, s.fy_start_month), opening: before.book, depreciation: round2(after.charged - before.charged),
      revaluation: revs.length ? round2(revs.reduce((n, r) => n + Number(r.new_value), 0) - revs.reduce((n, r) => n + stateAt(a, addDays(r.revaluation_date, -1), s).book, 0)) : 0,
      closing: after.book, partial: end > until,
    });
  }
  return rows;
}

// ---------------------------------------------------------------- income tax book

export interface TaxBlockRow {
  rate: number; opening: number; additions_full: number; additions_half: number; deletions: number;
  depreciation: number; closing: number; short_term_gain: number; short_term_loss: number; assets: number;
}

const halfRate = (a: DepAsset, y: number, s: FinanceSettings) =>
  dayNo(fyEnd(y, s.fy_start_month)) - dayNo(a.start!) + 1 < s.tax_half_rate_days;

/**
 * Block-of-assets WDV for every financial year up to `targetYear`; returns the rows for that year.
 * Opening WDV is built up from the assets in the register (assets bought before the register began
 * enter at cost in their own year).
 */
export function taxBlocks(assets: DepAsset[], targetYear: number, s: FinanceSettings): TaxBlockRow[] {
  const taxable = assets.filter((a) => a.start && a.cost > 0 && a.tax_rate > 0);
  const byRate = new Map<number, DepAsset[]>();
  for (const a of taxable) byRate.set(a.tax_rate, [...(byRate.get(a.tax_rate) ?? []), a]);
  const out: TaxBlockRow[] = [];
  for (const [rate, list] of [...byRate.entries()].sort((x, y) => y[0] - x[0])) {
    const firstYear = Math.min(...list.map((a) => fyYear(a.start!, s.fy_start_month)));
    let opening = 0, row: TaxBlockRow | null = null;
    for (let y = firstYear; y <= targetYear; y++) {
      const fs = fyStart(y, s.fy_start_month), fe = fyEnd(y, s.fy_start_month);
      const added = list.filter((a) => a.start! >= fs && a.start! <= fe);
      const full = added.filter((a) => !halfRate(a, y, s)).reduce((n, a) => n + a.cost, 0);
      const half = added.filter((a) => halfRate(a, y, s)).reduce((n, a) => n + a.cost, 0);
      const deletions = list.filter((a) => a.disposed_at && a.disposed_at >= fs && a.disposed_at <= fe).reduce((n, a) => n + Number(a.disposal_value ?? 0), 0);
      const base = opening + full + half - deletions;
      const remaining = list.filter((a) => a.start! <= fe && !(a.disposed_at && a.disposed_at <= fe)).length;
      let dep = 0, gain = 0, loss = 0, closing = base;
      if (base < 0) { gain = -base; closing = 0; }                       // sale proceeds exceed the block
      else if (remaining === 0 && (opening + full + half) > 0) { loss = base; closing = 0; } // block ceases
      else {
        const fullBase = Math.max(0, opening + full - deletions);
        const halfBase = Math.max(0, half - Math.max(0, deletions - (opening + full)));
        dep = (fullBase * rate) / 100 + (halfBase * rate) / 200;
        closing = base - dep;
      }
      row = { rate, opening: round2(opening), additions_full: round2(full), additions_half: round2(half), deletions: round2(deletions),
        depreciation: round2(dep), closing: round2(closing), short_term_gain: round2(gain), short_term_loss: round2(loss), assets: remaining };
      opening = closing;
    }
    if (row) out.push(row);
  }
  return out;
}

/** Notional tax WDV of one asset (for information; the return is filed per block). */
export function taxAssetSchedule(a: DepAsset, s: FinanceSettings, until: string) {
  if (!a.start || !a.cost || a.tax_rate <= 0) return [];
  const rows = [];
  let opening = 0;
  const lastYear = fyYear(a.disposed_at && a.disposed_at < until ? a.disposed_at : until, s.fy_start_month);
  for (let y = fyYear(a.start, s.fy_start_month); y <= lastYear; y++) {
    const addition = y === fyYear(a.start, s.fy_start_month) ? a.cost : 0;
    const disposed = a.disposed_at && fyYear(a.disposed_at, s.fy_start_month) === y;
    const dep = disposed ? 0 : (opening * a.tax_rate) / 100 + (addition * a.tax_rate) / (halfRate(a, y, s) && addition ? 200 : 100);
    const closing = disposed ? 0 : opening + addition - dep;
    rows.push({ fy: fyLabel(y, s.fy_start_month), opening: round2(opening), addition: round2(addition), depreciation: round2(dep),
      closing: round2(closing), half_rate: !!addition && halfRate(a, y, s), disposed: !!disposed });
    opening = closing;
  }
  return rows;
}

// ---------------------------------------------------------------- loading

export async function financeSettings(): Promise<FinanceSettings> {
  const r = (await query(`SELECT value FROM app_setting WHERE key = 'finance'`))[0]?.value ?? {};
  return { ...DEFAULT_FINANCE, ...r, gl: { ...DEFAULT_FINANCE.gl, ...(r.gl ?? {}) } };
}

/** Assets with everything the engine needs. `where` filters the asset table (alias a). */
export async function loadDepAssets(where = 'true', params: unknown[] = []): Promise<DepAsset[]> {
  const rows = await query(`SELECT a.id, a.asset_no, a.name, a.status, a.category_id, c.name AS category_name,
      a.department_id, d.name AS department_name, d.cost_center, COALESCE(a.cost, 0)::float AS cost,
      COALESCE(a.capitalization_date, a.acquisition_date)::text AS start, a.disposed_at::text AS disposed_at,
      a.disposal_value::float AS disposal_value,
      COALESCE(a.dep_method, c.depreciation_method) AS method, COALESCE(a.useful_life_months, c.useful_life_months) AS life_months,
      COALESCE(a.salvage_percent, c.salvage_percent)::float AS salvage_percent, c.tax_rate_percent::float AS tax_rate,
      a.uop_total_units::float AS uop_total_units, a.uop_start_reading::float AS uop_start_reading, a.uop_meter_key,
      COALESCE(c.gl_asset, pc.gl_asset) AS gl_asset, COALESCE(c.gl_accum_dep, pc.gl_accum_dep) AS gl_accum_dep,
      COALESCE(c.gl_dep_expense, pc.gl_dep_expense) AS gl_dep_expense
    FROM asset a JOIN asset_category c ON c.id = a.category_id LEFT JOIN asset_category pc ON pc.id = c.parent_id
    LEFT JOIN department d ON d.id = a.department_id WHERE ${where} ORDER BY a.asset_no`, params);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [revs, readings] = await Promise.all([
    query(`SELECT asset_id, revaluation_date::text AS revaluation_date, new_value::float AS new_value FROM asset_revaluation WHERE asset_id = ANY($1)`, [ids]),
    query(`SELECT m.asset_id, (m.read_at AT TIME ZONE 'UTC')::date::text AS date, m.value::float AS value FROM meter_reading m
      JOIN asset a ON a.id = m.asset_id WHERE m.asset_id = ANY($1) AND m.meter_key = a.uop_meter_key ORDER BY m.read_at`, [ids]),
  ]);
  return rows.map((r) => ({
    ...r,
    revaluations: revs.filter((x) => x.asset_id === r.id),
    readings: readings.filter((x) => x.asset_id === r.id),
  }));
}

export { round2 };
