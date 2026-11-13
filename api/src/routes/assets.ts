import { Router, type Request } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { one, query, tx } from '../db.js';
import { can, requireAuth, requireRole } from '../auth.js';
import { badRequest, notFound } from '../errors.js';
import { coerce, resolveTemplate, validateAttributes } from '../templates.js';
import { config } from '../config.js';
import { atDisposal, financeSettings, loadDepAssets } from '../depreciation.js';
import { lockedUntil } from './finance.js';
import { notify } from '../notifications.js';

export const assetsRouter = Router();
assetsRouter.use(requireAuth);

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

/** Columns every asset has, whatever its category. */
const coreBody = z.object({
  name: z.string().min(1).max(200),
  location_id: uuid.nullish(),
  department_id: uuid.nullish(),
  parent_asset_id: uuid.nullish(),
  acquisition_date: date.nullish(),
  capitalization_date: date.nullish(),
  cost: z.number().nonnegative().nullish(),
  currency: z.string().length(3).optional(),
  vendor: z.string().nullish(),
  po_number: z.string().nullish(),
  invoice_number: z.string().nullish(),
  warranty_expiry: date.nullish(),
  rfid_epc: z.string().regex(/^[0-9A-Fa-f]{8,64}$/, 'RFID EPC must be hex').nullish(),
  // depreciation overrides; blank means "as the category"
  dep_method: z.enum(['straight_line', 'wdv', 'units_of_production', 'none']).nullish(),
  useful_life_months: z.number().int().positive().nullish(),
  salvage_percent: z.number().min(0).max(100).nullish(),
  uop_meter_key: z.string().nullish(),
  uop_total_units: z.number().positive().nullish(),
  uop_start_reading: z.number().nonnegative().nullish(),
  attributes: z.record(z.string(), z.unknown()).default({}),
});

export async function addEvent(c: pg.PoolClient, assetId: string, type: string, actorId: string | null, data: object = {}) {
  await c.query('INSERT INTO asset_event (asset_id, event_type, actor_id, data) VALUES ($1,$2,$3,$4)', [assetId, type, actorId, JSON.stringify(data)]);
}

async function nextAssetNo(c: pg.PoolClient, categoryId: string) {
  const r = (await c.query(
    'UPDATE asset_category SET next_number = next_number + 1 WHERE id = $1 RETURNING number_prefix, next_number - 1 AS n',
    [categoryId])).rows[0];
  if (!r) throw badRequest('Unknown category');
  return `${r.number_prefix}-${String(r.n).padStart(5, '0')}`;
}

function newEpc() {
  // 96-bit EPC as 24 hex characters, ready to encode onto a UHF RFID tag.
  return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** Employees only see assets they hold. */
function scope(req: Request, where: string[], params: unknown[]) {
  if (req.user!.role === 'employee') {
    params.push(req.user!.id);
    where.push(`a.custodian_id = $${params.length}`);
  }
}

async function loadAsset(req: Request, rawId: string | string[], c?: pg.PoolClient) {
  const id = String(rawId);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Asset not found");
  const sql = 'SELECT * FROM asset WHERE id = $1' + (c ? ' FOR UPDATE' : '');
  const a = c ? (await c.query(sql, [id])).rows[0] : await one(sql, [id]);
  if (!a) throw notFound('Asset not found');
  if (req.user!.role === 'employee' && a.custodian_id !== req.user!.id) throw notFound('Asset not found');
  return a;
}

const LIST_COLS = `a.id, a.asset_no, a.name, a.status, a.qr_code, a.rfid_epc, a.cost, a.currency, a.acquisition_date,
  a.warranty_expiry, a.attributes, a.category_id, c.name AS category_name, c.tracking_mode,
  a.location_id, l.name AS location_name, a.department_id, d.name AS department_name,
  a.custodian_id, u.name AS custodian_name, a.updated_at`;
const LIST_JOINS = `FROM asset a JOIN asset_category c ON c.id = a.category_id
  LEFT JOIN location l ON l.id = a.location_id LEFT JOIN department d ON d.id = a.department_id
  LEFT JOIN app_user u ON u.id = a.custodian_id`;

assetsRouter.get('/assets', async (req, res) => {
  const q = req.query as Record<string, string>;
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  scope(req, where, params);
  if (q.q) {
    const s = p(`%${q.q}%`);
    where.push(`(a.name ILIKE ${s} OR a.asset_no ILIKE ${s} OR a.qr_code ILIKE ${s} OR a.rfid_epc ILIKE ${s} OR a.attributes::text ILIKE ${s})`);
  }
  if (q.category_id) {
    // a category includes its sub-categories
    where.push(`a.category_id IN (WITH RECURSIVE t AS (SELECT id FROM asset_category WHERE id = ${p(q.category_id)}
      UNION ALL SELECT c2.id FROM asset_category c2 JOIN t ON c2.parent_id = t.id) SELECT id FROM t)`);
  }
  if (q.location_id) {
    where.push(`a.location_id IN (WITH RECURSIVE t AS (SELECT id FROM location WHERE id = ${p(q.location_id)}
      UNION ALL SELECT l2.id FROM location l2 JOIN t ON l2.parent_id = t.id) SELECT id FROM t)`);
  }
  if (q.status) where.push(`a.status = ANY(${p(q.status.split(','))})`);
  else if (q.include_disposed !== 'true') where.push(`a.status <> 'disposed'`);
  if (q.department_id) where.push(`a.department_id = ${p(q.department_id)}`);
  if (q.custodian_id) where.push(`a.custodian_id = ${p(q.custodian_id)}`);
  // attribute filters: ?attr.fuel_type=Diesel
  for (const [k, v] of Object.entries(q)) {
    if (!k.startsWith('attr.') || !v) continue;
    const key = k.slice(5);
    if (!/^[a-z][a-z0-9_]*$/.test(key)) throw badRequest(`Bad attribute filter ${key}`);
    where.push(`a.attributes->>${p(key)} ILIKE ${p(`%${v}%`)}`);
  }
  const sortable: Record<string, string> = {
    asset_no: 'a.asset_no', name: 'a.name', cost: 'a.cost', acquisition_date: 'a.acquisition_date',
    status: 'a.status', category_name: 'c.name', updated_at: 'a.updated_at',
  };
  const sort = sortable[q.sort ?? ''] ?? 'a.updated_at';
  const dir = q.order === 'asc' ? 'ASC' : 'DESC';
  const pageSize = Math.min(Number(q.page_size ?? 25) || 25, 500);
  const page = Math.max(Number(q.page ?? 1) || 1, 1);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [count] = await query(`SELECT count(*)::int AS total, COALESCE(sum(a.cost),0) AS total_cost ${LIST_JOINS} ${w}`, params);
  const rows = await query(`SELECT ${LIST_COLS} ${LIST_JOINS} ${w} ORDER BY ${sort} ${dir} NULLS LAST, a.asset_no
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params);
  res.json({ ...count, page, page_size: pageSize, rows });
});

/** Scan lookup: QR code, asset number or RFID EPC. */
assetsRouter.get('/assets/lookup/:code', async (req, res) => {
  const code = String(req.params.code).trim();
  const a = await one('SELECT id FROM asset WHERE qr_code = $1 OR asset_no = $1 OR upper(rfid_epc) = upper($1)', [code]);
  if (!a) throw notFound(`No asset with tag ${code}`);
  await loadAsset(req, a.id);
  res.json(a);
});

assetsRouter.get('/assets/:id', async (req, res) => {
  const a = await loadAsset(req, req.params.id);
  const detail = await one(`SELECT ${LIST_COLS}, a.*, c.code AS category_code, c.depreciation_method, c.useful_life_months,
      c.salvage_percent, pa.asset_no AS parent_asset_no, pa.name AS parent_asset_name, cb.name AS created_by_name
    ${LIST_JOINS} LEFT JOIN asset pa ON pa.id = a.parent_asset_id LEFT JOIN app_user cb ON cb.id = a.created_by
    WHERE a.id = $1`, [a.id]);
  const [template, events, assignments, documents, components] = await Promise.all([
    resolveTemplate(a.category_id),
    query(`SELECT e.*, u.name AS actor_name FROM asset_event e LEFT JOIN app_user u ON u.id = e.actor_id
      WHERE e.asset_id = $1 ORDER BY e.at DESC, e.id DESC`, [a.id]),
    query(`SELECT s.*, u.name AS assignee_name, d.name AS department_name, l.name AS location_name, b.name AS assigned_by_name
      FROM assignment s LEFT JOIN app_user u ON u.id = s.assignee_user_id LEFT JOIN department d ON d.id = s.assignee_department_id
      LEFT JOIN location l ON l.id = s.location_id LEFT JOIN app_user b ON b.id = s.assigned_by
      WHERE s.asset_id = $1 ORDER BY s.assigned_at DESC`, [a.id]),
    query(`SELECT doc.id, doc.doc_type, doc.file_name, doc.mime_type, doc.size_bytes, doc.expiry_date, doc.uploaded_at, u.name AS uploaded_by_name
      FROM document doc LEFT JOIN app_user u ON u.id = doc.uploaded_by WHERE doc.asset_id = $1 ORDER BY doc.uploaded_at DESC`, [a.id]),
    query('SELECT id, asset_no, name, status FROM asset WHERE parent_asset_id = $1 ORDER BY asset_no', [a.id]),
  ]);
  res.json({ ...detail, template, events, assignments, documents, components });
});

assetsRouter.post('/assets', requireRole(can.writeAssets), async (req, res) => {
  const b = coreBody.extend({ category_id: uuid }).parse(req.body);
  const tpl = await resolveTemplate(b.category_id);
  const attributes = validateAttributes(tpl.fields, b.attributes);
  const created = await tx(async (c) => {
    const assetNo = await nextAssetNo(c, b.category_id);
    const a = (await c.query(`INSERT INTO asset (asset_no, name, category_id, template_version, qr_code, rfid_epc, location_id,
        department_id, parent_asset_id, acquisition_date, capitalization_date, cost, currency, vendor, po_number,
        invoice_number, warranty_expiry, attributes, created_by, dep_method, useful_life_months, salvage_percent, uop_meter_key,
        uop_total_units, uop_start_reading)
      VALUES ($1,$2,$3,$4,$1,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING *`,
      [assetNo, b.name, b.category_id, tpl.version, (b.rfid_epc ?? newEpc()).toUpperCase(), b.location_id ?? null,
        b.department_id ?? null, b.parent_asset_id ?? null, b.acquisition_date ?? null, b.capitalization_date ?? b.acquisition_date ?? null,
        b.cost ?? null, b.currency ?? config.currency, b.vendor ?? null, b.po_number ?? null, b.invoice_number ?? null,
        b.warranty_expiry ?? null, JSON.stringify(attributes), req.user!.id, b.dep_method ?? null, b.useful_life_months ?? null,
        b.salvage_percent ?? null, b.uop_meter_key ?? null, b.uop_total_units ?? null, b.uop_start_reading ?? null])).rows[0];
    await addEvent(c, a.id, 'registered', req.user!.id, { asset_no: assetNo, cost: a.cost, location_id: a.location_id });
    await addEvent(c, a.id, 'tagged', req.user!.id, { qr_code: a.qr_code, rfid_epc: a.rfid_epc });
    return a;
  });
  res.status(201).json(created);
});

assetsRouter.put('/assets/:id', requireRole(can.writeAssets), async (req, res) => {
  const b = coreBody.partial().extend({ attributes: z.record(z.string(), z.unknown()).optional() }).parse(req.body);
  const out = await tx(async (c) => {
    const a = await loadAsset(req, req.params.id, c);
    if (a.status === 'disposed') throw badRequest('A disposed asset cannot be edited');
    const tpl = await resolveTemplate(a.category_id);
    const attributes = b.attributes ? validateAttributes(tpl.fields, b.attributes) : a.attributes;
    const next = { ...a, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)), attributes };
    if (b.rfid_epc) next.rfid_epc = b.rfid_epc.toUpperCase();
    // what changed, for the history
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of Object.keys(coreBody.shape)) {
      if (k === 'attributes') continue;
      if (String(a[k] ?? '') !== String(next[k] ?? '')) changes[k] = { from: a[k], to: next[k] };
    }
    const keys = new Set([...Object.keys(a.attributes), ...Object.keys(attributes)]);
    for (const k of keys) {
      if (JSON.stringify(a.attributes[k]) !== JSON.stringify(attributes[k])) changes[`attributes.${k}`] = { from: a.attributes[k], to: attributes[k] };
    }
    const u = (await c.query(`UPDATE asset SET name=$2, location_id=$3, department_id=$4, parent_asset_id=$5, acquisition_date=$6,
        capitalization_date=$7, cost=$8, currency=$9, vendor=$10, po_number=$11, invoice_number=$12, warranty_expiry=$13,
        rfid_epc=$14, attributes=$15, template_version=$16, dep_method=$17, useful_life_months=$18, salvage_percent=$19,
        uop_meter_key=$20, uop_total_units=$21, uop_start_reading=$22, updated_at=now() WHERE id=$1 RETURNING *`,
      [a.id, next.name, next.location_id, next.department_id, next.parent_asset_id, next.acquisition_date, next.capitalization_date,
        next.cost, next.currency, next.vendor, next.po_number, next.invoice_number, next.warranty_expiry, next.rfid_epc,
        JSON.stringify(attributes), tpl.version, next.dep_method, next.useful_life_months, next.salvage_percent, next.uop_meter_key,
        next.uop_total_units, next.uop_start_reading])).rows[0];
    if (Object.keys(changes).length) await addEvent(c, a.id, 'updated', req.user!.id, { changes });
    return u;
  });
  res.json(out);
});

// ---------------------------------------------------------------- lifecycle actions

const assignBody = z.object({
  user_id: uuid.nullish(),
  department_id: uuid.nullish(),
  location_id: uuid.nullish(),
  expected_return: date.nullish(),
  condition: z.string().nullish(),
  notes: z.string().nullish(),
}).refine((b) => b.user_id || b.department_id, 'Choose a person or a department');

assetsRouter.post('/assets/:id/assign', requireRole(can.writeAssets), async (req, res) => {
  const b = assignBody.parse(req.body);
  await tx(async (c) => {
    const a = await loadAsset(req, req.params.id, c);
    if (a.status !== 'available') throw badRequest(`Only available assets can be assigned (this one is ${a.status.replace('_', ' ')})`);
    let dept = b.department_id ?? null;
    if (!dept && b.user_id) dept = (await c.query('SELECT department_id FROM app_user WHERE id = $1', [b.user_id])).rows[0]?.department_id ?? null;
    await c.query(`INSERT INTO assignment (asset_id, assignee_user_id, assignee_department_id, location_id, assigned_by,
        expected_return, condition_out, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [a.id, b.user_id ?? null, dept, b.location_id ?? a.location_id, req.user!.id, b.expected_return ?? null, b.condition ?? null, b.notes ?? null]);
    await c.query(`UPDATE asset SET status='in_use', custodian_id=$2, department_id=COALESCE($3, department_id),
        location_id=COALESCE($4, location_id), updated_at=now() WHERE id=$1`, [a.id, b.user_id ?? null, dept, b.location_id ?? null]);
    await addEvent(c, a.id, 'assigned', req.user!.id, { ...b, department_id: dept });
    await notify(c, { type: 'asset_assigned', title: `${a.asset_no} ${a.name} is now with you`,
      body: b.expected_return ? `Please return it by ${b.expected_return}` : undefined, link: `/assets/${a.id}`,
      users: [b.user_id], except: req.user!.id, dedupe: `assigned:${a.id}:${Date.now()}` });
  });
  res.json({ ok: true });
});

assetsRouter.post('/assets/:id/return', requireRole(can.writeAssets), async (req, res) => {
  const b = z.object({ condition: z.string().nullish(), notes: z.string().nullish(), location_id: uuid.nullish() }).parse(req.body);
  await tx(async (c) => {
    const a = await loadAsset(req, req.params.id, c);
    if (a.status !== 'in_use') throw badRequest('This asset is not currently assigned');
    await c.query(`UPDATE assignment SET returned_at = now(), condition_in = $2, notes = COALESCE($3, notes)
      WHERE asset_id = $1 AND returned_at IS NULL`, [a.id, b.condition ?? null, b.notes ?? null]);
    await c.query(`UPDATE asset SET status='available', custodian_id=NULL, location_id=COALESCE($2, location_id), updated_at=now()
      WHERE id=$1`, [a.id, b.location_id ?? null]);
    await addEvent(c, a.id, 'returned', req.user!.id, b);
    await notify(c, { type: 'asset_returned', title: `${a.asset_no} ${a.name} has been returned`, body: b.condition ? `Condition: ${b.condition}` : undefined,
      link: `/assets/${a.id}`, users: [a.custodian_id], except: req.user!.id, dedupe: `returned:${a.id}:${Date.now()}` });
  });
  res.json({ ok: true });
});

assetsRouter.post('/assets/:id/transfer', requireRole(can.writeAssets), async (req, res) => {
  const b = z.object({
    location_id: uuid.nullish(), department_id: uuid.nullish(), reason: z.string().min(1, 'Give a reason for the transfer'),
  }).refine((x) => x.location_id || x.department_id, 'Choose a new location or department').parse(req.body);
  await tx(async (c) => {
    const a = await loadAsset(req, req.params.id, c);
    if (['disposed', 'lost'].includes(a.status)) throw badRequest(`A ${a.status} asset cannot be transferred`);
    await c.query('UPDATE asset SET location_id=COALESCE($2, location_id), department_id=COALESCE($3, department_id), updated_at=now() WHERE id=$1',
      [a.id, b.location_id ?? null, b.department_id ?? null]);
    await addEvent(c, a.id, 'transferred', req.user!.id, {
      reason: b.reason,
      ...(b.location_id ? { location: { from: a.location_id, to: b.location_id } } : {}),
      ...(b.department_id ? { department: { from: a.department_id, to: b.department_id } } : {}),
    });
  });
  res.json({ ok: true });
});

/** Maintenance in/out, mark lost or found. Assignment and disposal have their own actions. */
const STATUS_MOVES: Record<string, string[]> = {
  available: ['under_maintenance', 'lost'],
  in_use: ['under_maintenance', 'lost'],
  under_maintenance: ['available', 'in_use'],
  in_transit: ['available'],
  lost: ['available'],
  disposed: [],
};

assetsRouter.post('/assets/:id/status', requireRole(can.setMaintenance), async (req, res) => {
  const b = z.object({ status: z.enum(['available', 'in_use', 'under_maintenance', 'lost']), notes: z.string().nullish() }).parse(req.body);
  await tx(async (c) => {
    const a = await loadAsset(req, req.params.id, c);
    if (!STATUS_MOVES[a.status]?.includes(b.status)) throw badRequest(`Cannot move from ${a.status.replace('_', ' ')} to ${b.status.replace('_', ' ')}`);
    // coming back from maintenance: back to its holder if it still has one
    if (b.status === 'in_use' && !a.custodian_id) {
      const open = (await c.query('SELECT 1 FROM assignment WHERE asset_id = $1 AND returned_at IS NULL', [a.id])).rowCount;
      if (!open) throw badRequest('Nobody holds this asset; assign it instead');
    }
    await c.query('UPDATE asset SET status=$2, updated_at=now() WHERE id=$1', [a.id, b.status]);
    const type = b.status === 'under_maintenance' ? 'maintenance_started'
      : a.status === 'under_maintenance' ? 'maintenance_completed'
      : b.status === 'lost' ? 'marked_lost' : a.status === 'lost' ? 'found' : 'status_changed';
    await addEvent(c, a.id, type, req.user!.id, { from: a.status, to: b.status, notes: b.notes ?? undefined });
  });
  res.json({ ok: true });
});

assetsRouter.post('/assets/:id/dispose', requireRole(can.dispose), async (req, res) => {
  const b = z.object({
    method: z.enum(['sold', 'scrapped', 'donated', 'written_off', 'returned_to_vendor']),
    date: date,
    value: z.number().nonnegative().nullish(),
    buyer: z.string().nullish(),
    notes: z.string().nullish(),
  }).parse(req.body);
  const locked = await lockedUntil();
  if (locked && b.date <= locked) throw badRequest(`Depreciation is posted up to ${locked}; the disposal date must be after that`);
  // book value and gain or loss at the disposal date (company book)
  const s = await financeSettings();
  const [dep] = await loadDepAssets('a.id = $1', [String(req.params.id)]);
  const result = dep ? atDisposal({ ...dep, disposed_at: b.date, disposal_value: b.value ?? 0 }, s) : null;
  await tx(async (c) => {
    const a = await loadAsset(req, req.params.id, c);
    if (a.status === 'disposed') throw badRequest('Already disposed');
    const kids = (await c.query(`SELECT count(*)::int AS n FROM asset WHERE parent_asset_id = $1 AND status <> 'disposed'`, [a.id])).rows[0].n;
    if (kids) throw badRequest(`Dispose or detach its ${kids} component(s) first`);
    const wos = (await c.query(`SELECT count(*)::int AS n FROM work_order WHERE asset_id = $1
      AND status IN ('requested','open','in_progress','on_hold')`, [a.id])).rows[0].n;
    if (wos) throw badRequest(`Complete or cancel its ${wos} open work order(s) first`);
    await c.query('UPDATE maintenance_plan SET active = false, updated_at = now() WHERE asset_id = $1 AND active', [a.id]);
    await c.query(`UPDATE assignment SET returned_at = now(), notes = COALESCE(notes,'') || ' [closed on disposal]'
      WHERE asset_id = $1 AND returned_at IS NULL`, [a.id]);
    await c.query(`UPDATE asset SET status='disposed', disposed_at=$2, disposal_method=$3, disposal_value=$4, custodian_id=NULL,
      disposal_book_value=$5, disposal_gain_loss=$6, updated_at=now() WHERE id=$1`,
      [a.id, b.date, b.method, b.value ?? null, result?.book ?? null, result?.gain_loss ?? null]);
    await addEvent(c, a.id, 'disposed', req.user!.id, { ...b, book_value: result?.book, gain_loss: result?.gain_loss });
  });
  res.json({ ok: true, book_value: result?.book ?? null, gain_loss: result?.gain_loss ?? null });
});

// ---------------------------------------------------------------- bulk import

/**
 * Import many assets of one category. Rows hold core columns plus attribute keys.
 * Location and department may be given by code. With dry_run, nothing is saved.
 * All rows are saved, or none: any invalid row fails the import and is reported.
 */
assetsRouter.post('/assets/import', requireRole(can.writeAssets), async (req, res) => {
  const b = z.object({ category_id: uuid, rows: z.array(z.record(z.string(), z.unknown())).min(1).max(5000), dry_run: z.boolean().default(false) }).parse(req.body);
  const tpl = await resolveTemplate(b.category_id);
  const locs = new Map((await query('SELECT id, code FROM location')).map((l) => [String(l.code).toLowerCase(), l.id]));
  const depts = new Map((await query('SELECT id, code FROM department')).map((d) => [String(d.code).toLowerCase(), d.id]));
  const coreKeys = new Set(['name', 'location_code', 'department_code', 'acquisition_date', 'cost', 'vendor', 'po_number',
    'invoice_number', 'warranty_expiry', 'rfid_epc', 'currency']);
  const parsed: { row: number; body: z.infer<typeof coreBody>; attributes: Record<string, unknown> }[] = [];
  const errors: { row: number; messages: string[] }[] = [];
  b.rows.forEach((raw, i) => {
    const row = i + 2; // spreadsheet row number, after the header
    const msgs: string[] = [];
    const s = (k: string) => (raw[k] === undefined || raw[k] === null || String(raw[k]).trim() === '' ? undefined : String(raw[k]).trim());
    const loc = s('location_code'), dept = s('department_code');
    if (loc && !locs.has(loc.toLowerCase())) msgs.push(`Unknown location code ${loc}`);
    if (dept && !depts.has(dept.toLowerCase())) msgs.push(`Unknown department code ${dept}`);
    const unknown = Object.keys(raw).filter((k) => !coreKeys.has(k) && !tpl.fields.some((f) => f.key === k) && s(k) !== undefined);
    if (unknown.length) msgs.push(`Unknown columns: ${unknown.join(', ')}`);
    const body = coreBody.safeParse({
      name: s('name'),
      location_id: loc ? locs.get(loc.toLowerCase()) : undefined,
      department_id: dept ? depts.get(dept.toLowerCase()) : undefined,
      acquisition_date: s('acquisition_date'),
      cost: s('cost') !== undefined ? Number(s('cost')!.replace(/,/g, '')) : undefined,
      vendor: s('vendor'), po_number: s('po_number'), invoice_number: s('invoice_number'),
      warranty_expiry: s('warranty_expiry'), rfid_epc: s('rfid_epc'), currency: s('currency'),
    });
    if (!body.success) msgs.push(...body.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`));
    let attributes: Record<string, unknown> = {};
    try {
      attributes = validateAttributes(tpl.fields, coerce(tpl.fields, raw));
    } catch (e: any) {
      msgs.push(...(e.details ?? [{ message: e.message }]).map((d: any) => d.message));
    }
    if (msgs.length) errors.push({ row, messages: msgs });
    else parsed.push({ row, body: body.data!, attributes });
  });
  if (errors.length || b.dry_run) return res.status(errors.length ? 400 : 200).json({ valid: parsed.length, errors, saved: 0 });
  const saved = await tx(async (c) => {
    for (const r of parsed) {
      const assetNo = await nextAssetNo(c, b.category_id);
      const a = (await c.query(`INSERT INTO asset (asset_no, name, category_id, template_version, qr_code, rfid_epc, location_id, department_id,
          acquisition_date, capitalization_date, cost, currency, vendor, po_number, invoice_number, warranty_expiry, attributes, created_by)
        VALUES ($1,$2,$3,$4,$1,$5,$6,$7,$8,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [assetNo, r.body.name, b.category_id, tpl.version, (r.body.rfid_epc ?? newEpc()).toUpperCase(), r.body.location_id ?? null,
          r.body.department_id ?? null, r.body.acquisition_date ?? null, r.body.cost ?? null, r.body.currency ?? config.currency,
          r.body.vendor ?? null, r.body.po_number ?? null, r.body.invoice_number ?? null, r.body.warranty_expiry ?? null,
          JSON.stringify(r.attributes), req.user!.id])).rows[0];
      await addEvent(c, a.id, 'registered', req.user!.id, { asset_no: assetNo, source: 'import', row: r.row });
    }
    return parsed.length;
  });
  res.status(201).json({ valid: parsed.length, errors: [], saved });
});

