/** Sample data so the app has something to show. Only runs when there are no assets yet. */
import bcrypt from 'bcryptjs';
import { one, query, tx } from './db.js';
import { resolveTemplate, validateAttributes } from './templates.js';

export async function demoData() {
  const any = await one('SELECT 1 FROM asset LIMIT 1');
  if (any) { console.log('assets exist, skipping demo data'); await demoMaintenance(); await demoMaintenanceHistory(); return; }

  await tx(async (c) => {
    const q = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows;
    const dept = async (code: string, name: string, cc: string) =>
      (await q('INSERT INTO department (code, name, cost_center) VALUES ($1,$2,$3) ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id', [code, name, cc]))[0].id;
    const D = {
      ops: await dept('OPS', 'Operations', 'CC100'),
      it: await dept('IT', 'Information Technology', 'CC200'),
      fin: await dept('FIN', 'Finance', 'CC300'),
      adm: await dept('ADM', 'Administration', 'CC400'),
      prj: await dept('PRJ', 'Projects', 'CC500'),
    };
    const loc = async (code: string, name: string, type: string, parent: string | null, lat?: number, lng?: number) =>
      (await q(`INSERT INTO location (code, name, type, parent_id, latitude, longitude) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [code, name, type, parent, lat ?? null, lng ?? null]))[0].id;
    const ho = await loc('HO', 'Head Office, Mumbai', 'site', null, 19.0760, 72.8777);
    const hoB = await loc('HO-A', 'Tower A', 'building', ho);
    const hoF3 = await loc('HO-A-3', 'Floor 3', 'floor', hoB);
    const hoSrv = await loc('HO-A-3-SRV', 'Server room', 'room', hoF3);
    const plant = await loc('PLT1', 'Plant 1, Pune', 'site', null, 18.5204, 73.8567);
    const plantShop = await loc('PLT1-SHOP', 'Machine shop', 'building', plant);
    const yard = await loc('PLT1-YARD', 'Vehicle yard', 'yard', plant);
    const site = await loc('PRJ-NH48', 'Project site NH-48', 'site', null, 21.1702, 72.8311);

    const pw = await bcrypt.hash('demo12345', 10);
    const user = async (email: string, name: string, role: string, dep: string, code: string) =>
      (await q(`INSERT INTO app_user (email, name, role, department_id, employee_code, password_hash) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [email, name, role, dep, code, pw]))[0].id;
    const U = {
      am: await user('manager@example.com', 'Asha Mehta', 'asset_manager', D.adm, 'E1001'),
      fin: await user('finance@example.com', 'Rahul Iyer', 'finance', D.fin, 'E1002'),
      it: await user('itadmin@example.com', 'Neha Kulkarni', 'it_admin', D.it, 'E1003'),
      fleet: await user('fleet@example.com', 'Vikram Singh', 'fleet_manager', D.ops, 'E1004'),
      emp: await user('employee@example.com', 'Priya Nair', 'employee', D.prj, 'E1005'),
    };
    const admin = (await q(`SELECT id FROM app_user WHERE role = 'admin' ORDER BY created_at LIMIT 1`))[0].id;
    const cat = async (code: string) => (await q('SELECT id FROM asset_category WHERE code = $1', [code]))[0].id;

    let i = 0;
    const asset = async (code: string, name: string, core: Record<string, unknown>, attrs: Record<string, unknown>) => {
      const categoryId = await cat(code);
      const tpl = await resolveTemplate(categoryId);
      const attributes = validateAttributes(tpl.fields, attrs);
      const r = (await q('UPDATE asset_category SET next_number = next_number + 1 WHERE id = $1 RETURNING number_prefix, next_number - 1 AS n', [categoryId]))[0];
      const no = `${r.number_prefix}-${String(r.n).padStart(5, '0')}`;
      const epc = (0xE2801160 + i++).toString(16).toUpperCase() + '0000' + String(r.n).padStart(12, '0');
      const a = (await q(`INSERT INTO asset (asset_no, qr_code, rfid_epc, name, category_id, template_version, location_id, department_id,
          acquisition_date, capitalization_date, cost, vendor, po_number, warranty_expiry, attributes, created_by)
        VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [no, epc, name, categoryId, tpl.version, core.location_id ?? null, core.department_id ?? null, core.acquisition_date ?? null,
          core.cost ?? null, core.vendor ?? null, core.po_number ?? null, core.warranty_expiry ?? null, JSON.stringify(attributes), admin]))[0];
      await q(`INSERT INTO asset_event (asset_id, event_type, actor_id, at, data) VALUES ($1,'registered',$2,$3,$4)`,
        [a.id, admin, `${core.acquisition_date ?? '2025-01-01'}T10:00:00+05:30`, JSON.stringify({ asset_no: no, source: 'demo' })]);
      return a.id as string;
    };
    const assign = async (assetId: string, userId: string, deptId: string, at: string) => {
      await q(`INSERT INTO assignment (asset_id, assignee_user_id, assignee_department_id, assigned_by, assigned_at, condition_out)
        VALUES ($1,$2,$3,$4,$5,'Good')`, [assetId, userId, deptId, admin, at]);
      await q(`UPDATE asset SET status = 'in_use', custodian_id = $2, department_id = $3 WHERE id = $1`, [assetId, userId, deptId]);
      await q(`INSERT INTO asset_event (asset_id, event_type, actor_id, at, data) VALUES ($1,'assigned',$2,$3,$4)`,
        [assetId, admin, at, JSON.stringify({ user_id: userId, department_id: deptId })]);
    };
    const soon = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

    const truck = await asset('VEH-TRK', 'Tata Signa 4825 tipper', { location_id: yard, department_id: D.ops, acquisition_date: '2023-04-12', cost: 4250000, vendor: 'Tata Motors Ltd', po_number: 'PO-23-0411' },
      { registration_no: 'MH12AB4521', vin: 'MAT448125N1K23456', make: 'Tata', model: 'Signa 4825.TK', year: 2023, fuel_type: 'Diesel', payload_capacity: 25000, odometer: 84213, axle_count: 3, gross_vehicle_weight: 47500, insurance_policy_no: 'NIA-77812', insurance_expiry: soon(12), road_tax_expiry: '2028-04-11', fitness_expiry: soon(45), puc_expiry: soon(20) });
    const car = await asset('VEH-CAR', 'Toyota Innova Crysta', { location_id: ho, department_id: D.adm, acquisition_date: '2024-08-01', cost: 2350000, vendor: 'Lakozy Toyota' },
      { registration_no: 'MH01EF9087', make: 'Toyota', model: 'Innova Crysta 2.4 VX', year: 2024, fuel_type: 'Diesel', seating_capacity: 7, odometer: 31220, insurance_expiry: '2027-07-31', puc_expiry: soon(5) });
    await asset('HEQ', 'CAT 320 excavator', { location_id: site, department_id: D.prj, acquisition_date: '2022-11-20', cost: 9800000, vendor: 'Gmmco Ltd' },
      { serial_no: 'CAT0320GKZ2M01234', make: 'Caterpillar', model: '320 GC', year: 2022, equipment_type: 'Excavator', operating_weight: 22.5, engine_hours: 6120, ownership: 'Owned', operator_certification_required: true, insurance_expiry: soon(25), inspection_due: soon(-3) });
    await asset('HEQ', 'ACE 14XW pick-and-carry crane', { location_id: plant, department_id: D.ops, acquisition_date: '2021-06-15', cost: 2150000 },
      { serial_no: 'ACE14XW2106789', make: 'ACE', model: '14XW', year: 2021, equipment_type: 'Crane', rated_capacity: 14, engine_hours: 8840, ownership: 'Owned' });
    await asset('PM', 'CNC vertical machining centre', { location_id: plantShop, department_id: D.ops, acquisition_date: '2020-02-10', cost: 6400000, vendor: 'BFW' },
      { serial_no: 'BFW-VMC-2002-118', make: 'BFW', model: 'Gaurav 1050', year: 2020, power_rating: 15, voltage: 415, installation_date: '2020-03-01', plant_section: 'Line 2', criticality: 'A - critical', running_hours: 21300, amc_expiry: soon(60) });
    await asset('PM', 'Diesel generator 500 kVA', { location_id: plant, department_id: D.ops, acquisition_date: '2019-09-05', cost: 3100000 },
      { serial_no: 'KOEL-500-19-2231', make: 'Kirloskar', model: 'KG1-500WS', year: 2019, power_rating: 400, voltage: 415, plant_section: 'Utilities', criticality: 'A - critical', running_hours: 9400 });
    await asset('IEQ', 'Air receiver tank 2 m³', { location_id: plantShop, department_id: D.ops, acquisition_date: '2021-01-18', cost: 185000 },
      { serial_no: 'ART-2M3-0091', make: 'Atlas Copco', pressure_rating: 11, calibration_interval_months: 12, last_calibration: '2025-11-02', next_calibration: soon(-10), inspection_authority: 'Directorate of Industrial Safety' });
    await asset('BLD', 'Plant 1 main factory shed', { location_id: plant, department_id: D.ops, acquisition_date: '2015-07-01', cost: 145000000 },
      { address: 'Plot 22, MIDC Chakan, Pune 410501', built_up_area: 12500, floors: 1, construction_type: 'Pre-engineered', year_built: 2015, usage: 'Factory', fire_noc_expiry: soon(28), insurance_expiry: '2027-03-31', location_point: { lat: 18.7603, lng: 73.8630 } });
    await asset('BLP', 'Site office porta cabin 20 ft', { location_id: site, department_id: D.prj, acquisition_date: '2024-01-10', cost: 420000 },
      { cabin_type: 'Site office', dimensions: '6 x 3 x 2.6', material: 'PUF panel', units: 1, utilities: ['Power', 'AC', 'Internet'], current_site: 'Project site NH-48', location_point: { lat: 21.1702, lng: 72.8311 }, condition: 'Good' });
    await asset('LND', 'Chakan industrial plot 22', { location_id: plant, acquisition_date: '2014-03-20', cost: 82000000 },
      { survey_no: 'Gat 112/2', title_deed_no: 'TD-PUN-2014-55231', area: 40000, village_city: 'Chakan', district_state: 'Pune, Maharashtra', ownership_type: 'Leasehold', land_use: 'Industrial', lease_start: '2014-03-20', lease_end: '2109-03-19', annual_rent: 1, property_tax_id: 'PMRDA-CH-77812', property_tax_due: soon(40),
        boundary: [[18.7612, 73.8621], [18.7612, 73.8640], [18.7594, 73.8640], [18.7594, 73.8621]], location_point: { lat: 18.7603, lng: 73.863 } });
    for (let k = 1; k <= 3; k++) {
      await asset('FNF', `Ergonomic chair ${k}`, { location_id: hoF3, department_id: D.adm, acquisition_date: '2024-05-02', cost: 18500, vendor: 'Featherlite' },
        { item_type: 'Chair', material: 'Mesh / nylon', colour: 'Black', quantity: 1, condition: 'Good' });
    }
    await asset('OEQ', 'Canon iR-ADV multifunction printer', { location_id: hoF3, department_id: D.adm, acquisition_date: '2023-10-11', cost: 265000 },
      { equipment_type: 'Copier', serial_no: 'CNQX330021', make: 'Canon', model: 'iR-ADV DX 4835', amc_vendor: 'Canon India', amc_expiry: soon(15), meter_reading: 182300 });
    const laptop = await asset('HIT', 'Dell Latitude 7450', { location_id: hoF3, department_id: D.it, acquisition_date: '2025-02-14', cost: 142000, vendor: 'Dell India', warranty_expiry: '2028-02-13' },
      { device_type: 'Laptop', serial_no: '7HQK2Y3', make: 'Dell', model: 'Latitude 7450', cpu: 'Intel Core Ultra 7 165U', ram_gb: 32, storage_gb: 512, os: 'Windows 11 Pro', hostname: 'LT-PNAIR', mac_address: 'A4:BB:6D:12:9C:01' });
    await asset('HIT', 'HPE ProLiant DL380 Gen11', { location_id: hoSrv, department_id: D.it, acquisition_date: '2024-06-30', cost: 1180000, warranty_expiry: soon(-5) },
      { device_type: 'Server', serial_no: 'SGH4123ABC', make: 'HPE', model: 'DL380 Gen11', cpu: '2 x Xeon Silver 4416+', ram_gb: 256, storage_gb: 7680, os: 'VMware ESXi 8', hostname: 'esx-01', ip_address: '10.10.3.11' });
    await asset('SIT', 'Microsoft 365 E3', { department_id: D.it, acquisition_date: '2025-04-01', cost: 2280000, vendor: 'Microsoft (via CSP)' },
      { product: 'Microsoft 365 E3', publisher: 'Microsoft', license_type: 'Per user', seats_purchased: 120, seats_used: 104, license_start: '2025-04-01', renewal_date: soon(55) });
    await asset('SIT', 'AutoCAD 2026', { department_id: D.prj, acquisition_date: '2025-09-15', cost: 340000 },
      { product: 'AutoCAD', version: '2026', publisher: 'Autodesk', license_type: 'Subscription', seats_purchased: 5, seats_used: 5, license_start: '2025-09-15', renewal_date: '2026-09-14' });

    await assign(truck, U.fleet, D.ops, '2023-05-01T09:00:00+05:30');
    await assign(car, U.am, D.adm, '2024-08-05T09:00:00+05:30');
    await assign(laptop, U.emp, D.prj, '2025-02-20T09:00:00+05:30');
  });
  console.log('demo data loaded');
  await demoMaintenance();
  await demoMaintenanceHistory();
}

/** Maintenance plans and work orders on the demo assets. Only runs when there are no plans yet. */
export async function demoMaintenance() {
  if (await one('SELECT 1 FROM maintenance_plan LIMIT 1')) return;
  if (!(await one(`SELECT 1 FROM asset WHERE name = 'Tata Signa 4825 tipper'`))) return; // not the demo data set

  await tx(async (c) => {
    const q = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows;
    const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const pw = await bcrypt.hash('demo12345', 10);
    const ops = (await q(`SELECT id FROM department WHERE code = 'OPS'`))[0]?.id ?? null;
    const user = async (email: string, name: string, role: string, code: string) =>
      (await q(`INSERT INTO app_user (email, name, role, department_id, employee_code, password_hash) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [email, name, role, ops, code, pw]))[0].id;
    const mgr = await user('maint@example.com', 'Suresh Patil', 'maintenance_manager', 'E1006');
    const tech = await user('tech@example.com', 'Arjun Rao', 'technician', 'E1007');
    const emp = (await q(`SELECT id FROM app_user WHERE email = 'employee@example.com'`))[0]?.id ?? null;
    const asset = async (name: string) => (await q('SELECT * FROM asset WHERE name = $1 LIMIT 1', [name]))[0];

    const plan = async (assetName: string, p: Record<string, any>) => {
      const a = await asset(assetName);
      if (!a) return;
      await q(`INSERT INTO maintenance_plan (asset_id, name, wo_type, priority, interval_value, interval_unit, meter_key, meter_interval,
          start_date, last_done_date, last_done_meter, next_due_date, next_due_meter, lead_days, meter_lead, checklist,
          estimated_hours, estimated_cost, assigned_to, vendor, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
        [a.id, p.name, p.wo_type ?? 'preventive', p.priority ?? 'medium', p.every?.[0] ?? null, p.every?.[1] ?? null,
          p.meter?.[0] ?? null, p.meter?.[1] ?? null, p.last_done_date ?? day(-30), p.last_done_date ?? null, p.last_done_meter ?? null,
          p.next_due_date ?? null, p.next_due_meter ?? null, p.lead_days ?? 7, p.meter_lead ?? 0,
          JSON.stringify((p.checklist ?? []).map((label: string, i: number) => ({ label, required: i === 0 }))),
          p.hours ?? null, p.cost ?? null, p.assigned_to ?? tech, p.vendor ?? null, mgr]);
    };
    await plan('Tata Signa 4825 tipper', { name: 'Engine oil and filter service', every: [6, 'month'], meter: ['odometer', 10000],
      last_done_date: day(-170), last_done_meter: 75000, next_due_date: day(10), next_due_meter: 85000, meter_lead: 1000,
      checklist: ['Drain and replace engine oil (15W-40)', 'Replace oil and fuel filters', 'Check air filter', 'Grease all points', 'Check tyre pressure'],
      hours: 4, cost: 18000, assigned_to: (await q(`SELECT id FROM app_user WHERE email = 'fleet@example.com'`))[0]?.id ?? tech });
    await plan('CAT 320 excavator', { name: '500-hour service', meter: ['engine_hours', 500], last_done_meter: 6000, next_due_meter: 6500,
      meter_lead: 50, checklist: ['Change engine oil and filter', 'Replace hydraulic return filter', 'Inspect track tension', 'Check bucket teeth'],
      hours: 6, cost: 42000, vendor: 'Gmmco Ltd' });
    await plan('Diesel generator 500 kVA', { name: 'DG set 250-hour service', priority: 'high', meter: ['running_hours', 250],
      last_done_meter: 9200, next_due_meter: 9450, meter_lead: 50,
      checklist: ['Change lube oil', 'Clean air filter', 'Check coolant level', 'Check battery and charger', 'Load test 30 minutes'], hours: 3 });
    await plan('CNC vertical machining centre', { name: 'Quarterly preventive maintenance', priority: 'high', every: [3, 'month'],
      last_done_date: day(-100), next_due_date: day(-8),
      checklist: ['Check spindle runout', 'Clean coolant tank', 'Lubricate ways and ball screws', 'Check axis backlash'], hours: 5 });
    await plan('Air receiver tank 2 m³', { name: 'Annual pressure test and calibration', wo_type: 'calibration', every: [1, 'year'],
      last_done_date: day(-375), next_due_date: day(-10), checklist: ['Hydraulic pressure test', 'Calibrate pressure gauge', 'Test safety valve'],
      vendor: 'Directorate of Industrial Safety' });
    await plan('HPE ProLiant DL380 Gen11', { name: 'Half-yearly firmware and health check', wo_type: 'inspection', every: [6, 'month'],
      last_done_date: day(-120), next_due_date: day(60), lead_days: 14, assigned_to: (await q(`SELECT id FROM app_user WHERE email = 'itadmin@example.com'`))[0]?.id ?? tech,
      checklist: ['Update iLO and BIOS firmware', 'Check RAID and disk health', 'Review IML logs'] });

    const wo = async (assetName: string, w: Record<string, any>) => {
      const a = await asset(assetName);
      if (!a) return null;
      const r = (await q(`INSERT INTO work_order (wo_no, asset_id, type, title, description, priority, status, takes_asset_offline,
          asset_status_before, requested_by, assigned_to, due_date, started_at, completed_at, closed_at, resolution, failure_cause,
          downtime_hours, external_cost, created_by, created_at)
        VALUES ('WO-' || lpad(nextval('work_order_no_seq')::text, 5, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
        RETURNING *`,
        [a.id, w.type, w.title, w.description ?? null, w.priority ?? 'medium', w.status, w.offline ?? true, w.before ?? null,
          w.requested_by ?? mgr, w.assigned_to ?? null, w.due_date ?? null, w.started_at ?? null, w.completed_at ?? null,
          w.closed_at ?? null, w.resolution ?? null, w.failure_cause ?? null, w.downtime_hours ?? null, w.external_cost ?? 0,
          w.requested_by ?? mgr, w.created_at ?? new Date().toISOString()]))[0];
      const ev = async (type: string, at: string, data: object, actor = mgr) =>
        q('INSERT INTO work_order_event (work_order_id, event_type, actor_id, at, data) VALUES ($1,$2,$3,$4,$5)', [r.id, type, actor, at, JSON.stringify(data)]);
      return { r, a, ev };
    };

    const brakes = await wo('Toyota Innova Crysta', { type: 'corrective', title: 'Brake pads worn, squeal on braking', priority: 'high',
      status: 'closed', assigned_to: tech, created_at: `${day(-40)}T09:30:00Z`, started_at: `${day(-39)}T10:00:00Z`,
      completed_at: `${day(-39)}T15:00:00Z`, closed_at: `${day(-38)}T11:00:00Z`, resolution: 'Replaced front brake pads and resurfaced discs',
      failure_cause: 'Wear', downtime_hours: 5, external_cost: 1200 });
    if (brakes) {
      await q(`INSERT INTO work_order_labour (work_order_id, user_id, work_date, hours, rate, created_by) VALUES ($1,$2,$3,4,450,$2)`, [brakes.r.id, tech, day(-39)]);
      await q(`INSERT INTO work_order_part (work_order_id, part_no, description, quantity, unit, unit_cost, created_by) VALUES
        ($1,'04465-0K290','Front brake pad set',1,'set',6800,$2), ($1,null,'Brake fluid DOT 4',1,'litre',650,$2)`, [brakes.r.id, tech]);
      await brakes.ev('created', `${day(-40)}T09:30:00Z`, { title: brakes.r.title });
      await brakes.ev('start', `${day(-39)}T10:00:00Z`, { from: 'open', to: 'in_progress' }, tech);
      await brakes.ev('complete', `${day(-39)}T15:00:00Z`, { from: 'in_progress', to: 'completed', resolution: brakes.r.resolution }, tech);
      await brakes.ev('close', `${day(-38)}T11:00:00Z`, { from: 'completed', to: 'closed' });
      await q(`INSERT INTO asset_event (asset_id, event_type, actor_id, at, data) VALUES ($1,'work_order_completed',$2,$3,$4)`,
        [brakes.a.id, tech, `${day(-39)}T15:00:00Z`, JSON.stringify({ work_order: brakes.r.wo_no, title: brakes.r.title })]);
    }

    const crane = await asset('ACE 14XW pick-and-carry crane');
    if (crane && crane.status === 'available') {
      const leak = await wo('ACE 14XW pick-and-carry crane', { type: 'breakdown', title: 'Hydraulic oil leak at boom cylinder', priority: 'critical',
        status: 'in_progress', before: 'available', assigned_to: tech, due_date: day(1), created_at: `${day(-1)}T07:45:00Z`,
        started_at: `${day(-1)}T08:30:00Z`, description: 'Operator reports oil dripping from the main boom cylinder; crane stopped.' });
      if (leak) {
        await q(`UPDATE asset SET status = 'under_maintenance' WHERE id = $1`, [crane.id]);
        await q(`INSERT INTO asset_event (asset_id, event_type, actor_id, at, data) VALUES ($1,'maintenance_started',$2,$3,$4)`,
          [crane.id, tech, `${day(-1)}T08:30:00Z`, JSON.stringify({ from: 'available', to: 'under_maintenance', work_order: leak.r.wo_no })]);
        await q(`INSERT INTO work_order_labour (work_order_id, user_id, work_date, hours, rate, created_by) VALUES ($1,$2,$3,3,450,$2)`, [leak.r.id, tech, day(-1)]);
        await leak.ev('created', `${day(-1)}T07:45:00Z`, { title: leak.r.title });
        await leak.ev('start', `${day(-1)}T08:30:00Z`, { from: 'open', to: 'in_progress' }, tech);
        await leak.ev('comment', `${day(-1)}T12:10:00Z`, { text: 'Seal kit ordered from ACE, expected tomorrow.' }, tech);
      }
    }

    const battery = await wo('Dell Latitude 7450', { type: 'corrective', title: 'Battery drains within two hours', status: 'requested',
      offline: false, requested_by: emp ?? mgr, priority: 'low', description: 'Battery health shows 61% in Dell Power Manager.' });
    if (battery) {
      await battery.ev('requested', new Date().toISOString(), { title: battery.r.title }, emp ?? mgr);
      await q(`INSERT INTO asset_event (asset_id, event_type, actor_id, data) VALUES ($1,'maintenance_requested',$2,$3)`,
        [battery.a.id, emp ?? mgr, JSON.stringify({ work_order: battery.r.wo_no, title: battery.r.title })]);
    }
  });
  console.log('demo maintenance data loaded');
}

/**
 * A year of finished maintenance on the demo assets, so the dashboard charts have something to show.
 * Only runs once: skipped when any work order finished more than 60 days ago already exists.
 */
export async function demoMaintenanceHistory() {
  if (await one(`SELECT 1 FROM work_order WHERE completed_at < now() - interval '60 days' LIMIT 1`)) return;
  if (!(await one(`SELECT 1 FROM asset WHERE name = 'Tata Signa 4825 tipper'`))) return;

  await tx(async (c) => {
    const q = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows;
    const tech = (await q(`SELECT id FROM app_user WHERE email = 'tech@example.com'`))[0]?.id ?? null;
    const mgr = (await q(`SELECT id FROM app_user WHERE email = 'maint@example.com'`))[0]?.id ?? null;
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // repeatable, so every demo looks the same
    const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
    const jobs: [string, string, string, string[]][] = [
      ['Tata Signa 4825 tipper', 'preventive', 'Engine oil and filter service', ['Engine oil 15W-40', 'Oil filter', 'Fuel filter']],
      ['Tata Signa 4825 tipper', 'corrective', 'Replace worn clutch plate', ['Clutch plate', 'Pressure plate']],
      ['Toyota Innova Crysta', 'preventive', 'Periodic service 20,000 km', ['Engine oil', 'Air filter']],
      ['CAT 320 excavator', 'preventive', '500-hour service', ['Hydraulic return filter', 'Engine oil filter']],
      ['CAT 320 excavator', 'breakdown', 'Track chain broken', ['Track link', 'Track pins']],
      ['ACE 14XW pick-and-carry crane', 'inspection', 'Load test and wire rope inspection', []],
      ['CNC vertical machining centre', 'preventive', 'Quarterly preventive maintenance', ['Way lube oil', 'Coolant']],
      ['CNC vertical machining centre', 'breakdown', 'Spindle drive alarm', ['Spindle drive card']],
      ['Diesel generator 500 kVA', 'preventive', 'DG set 250-hour service', ['Lube oil', 'Air filter element']],
      ['Air receiver tank 2 m³', 'calibration', 'Pressure gauge calibration', []],
      ['Canon iR-ADV multifunction printer', 'corrective', 'Paper jam in tray 2', ['Pickup roller']],
      ['HPE ProLiant DL380 Gen11', 'corrective', 'Replace failed disk in RAID', ['1.92 TB SSD']],
    ];
    const assets = new Map((await q('SELECT id, name FROM asset')).map((a) => [a.name, a.id]));
    let made = 0;
    for (let back = 11; back >= 2; back--) {
      for (let k = 0, n = 1 + Math.floor(rnd() * 3); k < n; k++) {
        const [assetName, type, title, parts] = pick(jobs);
        const assetId = assets.get(assetName);
        if (!assetId) continue;
        const start = new Date(); start.setUTCDate(1); start.setUTCMonth(start.getUTCMonth() - back);
        start.setUTCDate(2 + Math.floor(rnd() * 24)); start.setUTCHours(4 + Math.floor(rnd() * 6), 0, 0, 0);
        const done = new Date(start.getTime() + (2 + rnd() * (type === 'breakdown' ? 60 : 10)) * 36e5);
        const vendor = type === 'calibration' || rnd() < 0.15 ? Math.round(2000 + rnd() * 18000) : 0;
        const w = (await q(`INSERT INTO work_order (wo_no, asset_id, type, title, priority, status, takes_asset_offline, requested_by,
            assigned_to, created_at, started_at, completed_at, closed_at, resolution, failure_cause, downtime_hours, external_cost, created_by)
          VALUES ('WO-' || lpad(nextval('work_order_no_seq')::text, 5, '0'), $1,$2,$3,$4,'closed',true,$5,$6,$7,$7,$8,$8,$9,$10,$11,$12,$5)
          RETURNING id, wo_no`,
          [assetId, type, title, type === 'breakdown' ? 'critical' : type === 'corrective' ? 'high' : 'medium', mgr, tech,
            start.toISOString(), done.toISOString(), 'Done as per checklist', type === 'breakdown' || type === 'corrective' ? pick(['Wear', 'Electrical fault', 'Lack of maintenance']) : null,
            Math.round(((done.getTime() - start.getTime()) / 36e5) * 100) / 100, vendor]))[0];
        await q(`INSERT INTO work_order_labour (work_order_id, user_id, work_date, hours, rate, created_by) VALUES ($1,$2,$3,$4,450,$2)`,
          [w.id, tech, start.toISOString().slice(0, 10), Math.round((1 + rnd() * 7) * 2) / 2]);
        for (const part of parts) {
          await q(`INSERT INTO work_order_part (work_order_id, description, quantity, unit_cost, created_by) VALUES ($1,$2,$3,$4,$5)`,
            [w.id, part, 1 + Math.floor(rnd() * 3), Math.round(300 + rnd() * (type === 'breakdown' ? 25000 : 4000)), tech]);
        }
        await q(`INSERT INTO work_order_event (work_order_id, event_type, actor_id, at, data) VALUES ($1,'created',$2,$3,'{}'), ($1,'close',$2,$4,'{"from":"completed","to":"closed"}')`,
          [w.id, mgr, start.toISOString(), done.toISOString()]);
        await q(`INSERT INTO asset_event (asset_id, event_type, actor_id, at, data) VALUES ($1,'work_order_completed',$2,$3,$4)`,
          [assetId, tech, done.toISOString(), JSON.stringify({ work_order: w.wo_no, title })]);
        made++;
      }
    }
    console.log(`demo maintenance history loaded (${made} work orders)`);
  });
}

/**
 * Demo GPS: geofences around the sites, simulated trackers on the truck, car, excavator and crane, three
 * days of history, and the simulator switched on. Only runs once (when there are no trackers yet).
 */
export async function demoTelematics() {
  if (await one('SELECT 1 FROM gps_device LIMIT 1')) return;
  const ids = (await query(`SELECT id FROM asset WHERE name = ANY($1) AND status NOT IN ('disposed','lost')`,
    [['Tata Signa 4825 tipper', 'Toyota Innova Crysta', 'CAT 320 excavator', 'ACE 14XW pick-and-carry crane']])).map((r) => r.id);
  if (!ids.length) return;
  const { addSimulatedDevices, simulatorBackfill, clearGeofenceCache } = await import('./telematics.js');
  const loc = async (code: string) => one('SELECT id, latitude::float AS lat, longitude::float AS lng FROM location WHERE code = $1', [code]);
  const [ho, plant, site] = [await loc('HO'), await loc('PLT1'), await loc('PRJ-NH48')];
  const circle = async (name: string, l: any, radius: number, color: string) => l?.lat && query(`INSERT INTO geofence (name, shape, center_lat, center_lng, radius_m,
    location_id, alert_on_exit, color) VALUES ($1,'circle',$2,$3,$4,$5,true,$6)`, [name, l.lat, l.lng, radius, l.id, color]);
  await circle('Head Office, Mumbai', ho, 3000, '#4356B8');
  await circle('Plant 1, Pune', plant, 3000, '#00999B');
  if (site?.lat) {
    const d = 0.006;
    await query(`INSERT INTO geofence (name, shape, polygon, location_id, alert_on_enter, alert_on_exit, color) VALUES ('Project site NH-48','polygon',$1,$2,true,true,'#F28C28')`,
      [JSON.stringify([[site.lat + d, site.lng - d], [site.lat + d, site.lng + d], [site.lat - d, site.lng + d], [site.lat - d, site.lng - d]]), site.id]);
  }
  clearGeofenceCache();
  if (!(await one(`SELECT 1 FROM app_setting WHERE key = 'telematics'`))) {
    await query(`INSERT INTO app_setting (key, value) VALUES ('telematics', $1)`, [JSON.stringify({ simulator_enabled: true })]);
  }
  await addSimulatedDevices(ids, null);
  console.log('demo GPS: loading 3 days of simulated history…');
  const n = await simulatorBackfill(3);
  console.log(`demo GPS loaded (${n} positions)`);
}
