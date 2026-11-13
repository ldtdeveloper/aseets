/**
 * Seeds the 11 asset categories with starter attribute templates, an admin user,
 * and (with --demo) sample locations, departments, users and assets.
 * Safe to run more than once: existing categories and users are left alone.
 */
import bcrypt from 'bcryptjs';
import { pool, tx } from './db.js';
import { migrate } from './migrate.js';
import { fieldList, type FieldSpec } from './templates.js';

type Cat = {
  code: string; name: string; prefix: string; method: 'straight_line' | 'wdv' | 'units_of_production' | 'none';
  life: number | null; tracking: 'none' | 'gps' | 'meter' | 'it' | 'license' | 'property'; description: string;
  fields: FieldSpec[]; children?: Omit<Cat, 'children'>[];
};

const t = (key: string, label: string, extra: Partial<FieldSpec> = {}): FieldSpec => ({ key, label, type: 'text', ...extra });
const n = (key: string, label: string, unit?: string, extra: Partial<FieldSpec> = {}): FieldSpec => ({ key, label, type: 'number', min: 0, ...(unit ? { unit } : {}), ...extra });
const d = (key: string, label: string, extra: Partial<FieldSpec> = {}): FieldSpec => ({ key, label, type: 'date', ...extra });
const s = (key: string, label: string, options: string[], extra: Partial<FieldSpec> = {}): FieldSpec => ({ key, label, type: 'select', options, ...extra });
const exp = (key: string, label: string): FieldSpec => d(key, label, { expiry: true, group: 'Compliance' });

const serial = t('serial_no', 'Serial number', { searchable: true });
const make = t('make', 'Make / manufacturer', { searchable: true });
const model = t('model', 'Model', { searchable: true });
const year = { ...n('year', 'Year of manufacture'), type: 'integer' as const, min: 1900, max: 2100 };
const condition = s('condition', 'Condition', ['New', 'Good', 'Fair', 'Poor', 'Damaged']);

export const CATEGORIES: Cat[] = [
  {
    code: 'VEH', name: 'Vehicles', prefix: 'VEH', method: 'wdv', life: 96, tracking: 'gps',
    description: 'Cars, trucks, buses, two-wheelers. GPS tracking in Phase 4.',
    fields: [
      t('registration_no', 'Registration number', { required: true, searchable: true }),
      t('vin', 'VIN / chassis number', { searchable: true }),
      t('engine_no', 'Engine number'),
      make, model, year,
      s('fuel_type', 'Fuel type', ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'], { searchable: true }),
      { ...n('seating_capacity', 'Seating capacity'), type: 'integer' },
      n('payload_capacity', 'Payload capacity', 'kg'),
      n('odometer', 'Odometer reading', 'km'),
      t('gps_device_id', 'GPS device ID', { help: 'IMEI or vendor device ID, used when telematics is connected' }),
      t('insurance_policy_no', 'Insurance policy number', { group: 'Compliance' }),
      exp('insurance_expiry', 'Insurance expiry'),
      exp('road_tax_expiry', 'Road tax expiry'),
      exp('permit_expiry', 'Permit expiry'),
      exp('fitness_expiry', 'Fitness certificate expiry'),
      exp('puc_expiry', 'Pollution (PUC) certificate expiry'),
      t('assigned_driver', 'Assigned driver'),
    ],
    children: [
      { code: 'VEH-CAR', name: 'Cars', prefix: 'CAR', method: 'wdv', life: 96, tracking: 'gps', description: 'Passenger cars and SUVs', fields: [] },
      {
        code: 'VEH-TRK', name: 'Trucks', prefix: 'TRK', method: 'wdv', life: 96, tracking: 'gps', description: 'Goods carriers',
        fields: [{ ...n('axle_count', 'Number of axles'), type: 'integer' }, n('gross_vehicle_weight', 'Gross vehicle weight', 'kg')],
      },
    ],
  },
  {
    code: 'HEQ', name: 'Heavy Equipment', prefix: 'HEQ', method: 'straight_line', life: 120, tracking: 'gps',
    description: 'Excavators, cranes, loaders, dozers, forklifts',
    fields: [
      serial, make, model, year,
      s('equipment_type', 'Equipment type', ['Excavator', 'Crane', 'Wheel loader', 'Bulldozer', 'Backhoe', 'Forklift', 'Grader', 'Roller', 'Other'], { searchable: true }),
      n('operating_weight', 'Operating weight', 'tonne'),
      n('rated_capacity', 'Rated capacity', 'tonne'),
      n('engine_hours', 'Engine hours', 'h'),
      t('attachments', 'Attachments', { type: 'textarea' }),
      { key: 'operator_certification_required', label: 'Operator certification required', type: 'boolean' },
      s('ownership', 'Ownership', ['Owned', 'Hired-in', 'Leased']),
      t('gps_device_id', 'GPS device ID'),
      exp('insurance_expiry', 'Insurance expiry'),
      exp('inspection_due', 'Statutory inspection due'),
    ],
  },
  {
    code: 'PM', name: 'Plant and Machinery', prefix: 'PM', method: 'straight_line', life: 180, tracking: 'meter',
    description: 'Production machines, compressors, generators, boilers',
    fields: [
      serial, make, model, year,
      t('capacity', 'Capacity / output', { help: 'e.g. 500 units/hour' }),
      n('power_rating', 'Power rating', 'kW'),
      n('voltage', 'Voltage', 'V'),
      d('installation_date', 'Installation date'),
      t('plant_section', 'Plant / line section', { searchable: true }),
      s('criticality', 'Criticality', ['A - critical', 'B - important', 'C - general'], { searchable: true }),
      n('running_hours', 'Running hours', 'h'),
      t('spare_parts', 'Key spare parts', { type: 'textarea' }),
      exp('amc_expiry', 'AMC expiry'),
    ],
  },
  {
    code: 'IEQ', name: 'Industrial Equipment', prefix: 'IEQ', method: 'straight_line', life: 120, tracking: 'meter',
    description: 'Pressure vessels, test and measuring equipment, tools',
    fields: [
      serial, make, model,
      t('rated_capacity', 'Rated capacity'),
      n('pressure_rating', 'Pressure rating', 'bar'),
      n('temperature_rating', 'Temperature rating', '°C'),
      { ...n('calibration_interval_months', 'Calibration interval', 'months'), type: 'integer' },
      d('last_calibration', 'Last calibration'),
      exp('next_calibration', 'Next calibration due'),
      t('safety_certificate_no', 'Safety certificate number', { group: 'Compliance' }),
      exp('safety_certificate_expiry', 'Safety certificate expiry'),
      t('inspection_authority', 'Inspection authority'),
    ],
  },
  {
    code: 'BLD', name: 'Buildings', prefix: 'BLD', method: 'straight_line', life: 720, tracking: 'property',
    description: 'Owned buildings and major structures',
    fields: [
      t('address', 'Address', { type: 'textarea', required: true }),
      n('built_up_area', 'Built-up area', 'sq m', { required: true }),
      { ...n('floors', 'Number of floors'), type: 'integer' },
      s('construction_type', 'Construction type', ['RCC', 'Steel frame', 'Load-bearing masonry', 'Pre-engineered', 'Other']),
      { ...n('year_built', 'Year built'), type: 'integer', min: 1800, max: 2100 },
      s('usage', 'Usage', ['Office', 'Factory', 'Warehouse', 'Residential', 'Retail', 'Mixed']),
      t('occupancy_certificate_no', 'Occupancy certificate number', { group: 'Compliance' }),
      exp('fire_noc_expiry', 'Fire NOC expiry'),
      d('last_structural_audit', 'Last structural audit'),
      exp('insurance_expiry', 'Insurance expiry'),
      { key: 'location_point', label: 'GPS location', type: 'gps_point' },
    ],
  },
  {
    code: 'BLP', name: 'Building Portable', prefix: 'BLP', method: 'straight_line', life: 120, tracking: 'gps',
    description: 'Porta cabins, site offices, containers',
    fields: [
      s('cabin_type', 'Type', ['Site office', 'Accommodation', 'Toilet block', 'Store', 'Container', 'Security cabin']),
      t('dimensions', 'Dimensions (L x W x H)', { unit: 'm' }),
      s('material', 'Material', ['MS (mild steel)', 'GI sheet', 'PUF panel', 'Fibre', 'Other']),
      { ...n('units', 'Number of modules'), type: 'integer', min: 1 },
      { key: 'utilities', label: 'Utilities', type: 'multiselect', options: ['Power', 'Water', 'AC', 'Sewage', 'Internet'] },
      t('current_site', 'Current site', { searchable: true }),
      { key: 'location_point', label: 'GPS location', type: 'gps_point' },
      condition,
    ],
  },
  {
    code: 'LND', name: 'Land', prefix: 'LND', method: 'none', life: null, tracking: 'property',
    description: 'Freehold and leasehold land. Not depreciated.',
    fields: [
      t('survey_no', 'Survey / plot number', { required: true, searchable: true }),
      t('title_deed_no', 'Title deed number', { searchable: true }),
      n('area', 'Area', 'sq m', { required: true }),
      t('village_city', 'Village / city', { searchable: true }),
      t('district_state', 'District / state'),
      s('ownership_type', 'Ownership', ['Freehold', 'Leasehold', 'Government allotted'], { required: true }),
      s('land_use', 'Land use / zoning', ['Industrial', 'Commercial', 'Agricultural', 'Residential', 'Mixed']),
      d('lease_start', 'Lease start'),
      exp('lease_end', 'Lease end'),
      n('annual_rent', 'Annual lease rent', 'INR'),
      t('property_tax_id', 'Property tax ID'),
      exp('property_tax_due', 'Property tax due'),
      t('encumbrances', 'Encumbrances / litigation', { type: 'textarea' }),
      { key: 'boundary', label: 'Boundary (lat, lng points)', type: 'geo_polygon', help: 'JSON list of [lat, lng] points' },
      { key: 'location_point', label: 'GPS location', type: 'gps_point' },
    ],
  },
  {
    code: 'FNF', name: 'Furniture and Fixtures', prefix: 'FNF', method: 'straight_line', life: 120, tracking: 'none',
    description: 'Desks, chairs, cabinets, partitions, fixtures',
    fields: [
      s('item_type', 'Item type', ['Desk', 'Chair', 'Cabinet', 'Table', 'Sofa', 'Rack', 'Partition', 'Fixture', 'Other'], { searchable: true }),
      t('material', 'Material'),
      t('dimensions', 'Dimensions', { unit: 'cm' }),
      t('colour', 'Colour'),
      { ...n('quantity', 'Quantity', undefined, { help: 'For pooled items below the capitalisation threshold' }), type: 'integer', min: 1 },
      condition,
    ],
  },
  {
    code: 'OEQ', name: 'Office Equipment', prefix: 'OEQ', method: 'straight_line', life: 60, tracking: 'meter',
    description: 'Printers, copiers, projectors, ACs, phones',
    fields: [
      s('equipment_type', 'Equipment type', ['Printer', 'Copier', 'Projector', 'Air conditioner', 'Water dispenser', 'Phone / EPABX', 'Shredder', 'Other'], { searchable: true }),
      serial, make, model,
      t('amc_vendor', 'AMC vendor'),
      exp('amc_expiry', 'AMC expiry'),
      n('meter_reading', 'Meter reading (pages / hours)'),
      t('consumables', 'Consumables (toner, filters)'),
    ],
  },
  {
    code: 'HIT', name: 'Hardware IT', prefix: 'HIT', method: 'straight_line', life: 36, tracking: 'it',
    description: 'Laptops, desktops, servers, network devices, mobiles',
    fields: [
      s('device_type', 'Device type', ['Laptop', 'Desktop', 'Server', 'Monitor', 'Switch', 'Router', 'Firewall', 'Storage', 'Mobile', 'Tablet', 'Printer', 'Other'], { required: true, searchable: true }),
      { ...serial, required: true }, make, model,
      t('cpu', 'Processor'),
      n('ram_gb', 'RAM', 'GB'),
      n('storage_gb', 'Storage', 'GB'),
      t('os', 'Operating system', { searchable: true }),
      t('hostname', 'Hostname', { searchable: true }),
      t('mac_address', 'MAC address', { searchable: true }),
      t('ip_address', 'IP address'),
      t('imei', 'IMEI (mobiles)'),
      { key: 'data_wiped', label: 'Data wiped (before disposal)', type: 'boolean' },
    ],
  },
  {
    code: 'SIT', name: 'Software IT', prefix: 'SIT', method: 'straight_line', life: 36, tracking: 'license',
    description: 'Licenses and subscriptions, amortised over their term',
    fields: [
      t('product', 'Product', { required: true, searchable: true }),
      t('version', 'Version'),
      t('publisher', 'Publisher', { searchable: true }),
      s('license_type', 'License type', ['Perpetual', 'Subscription', 'Per user', 'Per device', 'Per core', 'Site / enterprise', 'Open source'], { required: true }),
      t('license_key', 'License key / contract ID'),
      { ...n('seats_purchased', 'Seats purchased'), type: 'integer' },
      { ...n('seats_used', 'Seats in use'), type: 'integer' },
      d('license_start', 'License start'),
      exp('renewal_date', 'Renewal / expiry date'),
      t('installed_on', 'Installed on (hardware asset numbers)', { type: 'textarea' }),
    ],
  },
];

/** Income Tax Act block rates (WDV): computers and software 40%, temporary structures 40%, buildings and furniture 10%, land none. */
function taxRate(code: string) {
  const top = code.split('-')[0];
  return ['HIT', 'SIT', 'BLP'].includes(top) ? 40 : ['BLD', 'FNF'].includes(top) ? 10 : top === 'LND' ? 0 : 15;
}

async function upsertCategory(c: import('pg').PoolClient, cat: Omit<Cat, 'children'>, parentId: string | null) {
  const existing = (await c.query('SELECT id FROM asset_category WHERE code = $1', [cat.code])).rows[0];
  if (existing) return existing.id as string;
  const fields = fieldList.parse(cat.fields);
  const row = (await c.query(`INSERT INTO asset_category (parent_id, code, name, description, number_prefix, depreciation_method,
      useful_life_months, salvage_percent, tracking_mode, tax_rate_percent) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [parentId, cat.code, cat.name, cat.description, cat.prefix, cat.method, cat.life, cat.method === 'none' ? 0 : 5, cat.tracking,
      taxRate(cat.code)])).rows[0];
  await c.query('INSERT INTO attribute_template (category_id, version, fields) VALUES ($1, 1, $2)', [row.id, JSON.stringify(fields)]);
  return row.id as string;
}

export async function seed({ demo = false } = {}) {
  await migrate();
  await tx(async (c) => {
    for (const cat of CATEGORIES) {
      const id = await upsertCategory(c, cat, null);
      for (const child of cat.children ?? []) await upsertCategory(c, child, id);
    }
    const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@example.com';
    const adminPassword = process.env.ADMIN_PASSWORD ?? 'admin12345';
    await c.query(`INSERT INTO app_user (email, name, role, password_hash) VALUES ($1, 'Administrator', 'admin', $2)
      ON CONFLICT (email) DO NOTHING`, [adminEmail, await bcrypt.hash(adminPassword, 10)]);
  });
  if (demo) await seedDemo();
}

async function seedDemo() {
  const { demoData } = await import('./demo.js');
  await demoData();
}

if (process.argv[1]?.endsWith('seed.ts')) {
  seed({ demo: process.argv.includes('--demo') })
    .then(() => { console.log('seed complete'); return pool.end(); })
    .catch((e) => { console.error(e.details ?? e); process.exit(1); });
}
