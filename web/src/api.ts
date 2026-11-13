export type Role =
  | 'admin' | 'asset_manager' | 'finance' | 'maintenance_manager' | 'technician'
  | 'approver' | 'fleet_manager' | 'it_admin' | 'employee' | 'auditor';

export interface User { id: string; email: string; name: string; role: Role }

export interface FieldSpec {
  key: string; label: string;
  type: 'text' | 'textarea' | 'number' | 'integer' | 'date' | 'boolean' | 'select' | 'multiselect' | 'email' | 'url' | 'gps_point' | 'geo_polygon';
  required?: boolean; unit?: string; options?: string[]; min?: number; max?: number;
  expiry?: boolean; searchable?: boolean; help?: string; group?: string; inheritedFrom?: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: any, public body?: any) { super(message); }
}

const TOKEN = 'am_token';
export const getToken = () => localStorage.getItem(TOKEN);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN));

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(isForm || body === undefined ? {} : { 'content-type': 'application/json' }), ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 401 && path !== '/auth/login') {
    setToken(null);
    window.location.href = '/login';
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText, data?.details, data);
  return data as T;
}
export const get = <T = any>(p: string) => api<T>('GET', p);
export const post = <T = any>(p: string, b?: unknown) => api<T>('POST', p, b ?? {});
export const put = <T = any>(p: string, b: unknown) => api<T>('PUT', p, b);
export const del = <T = any>(p: string) => api<T>('DELETE', p);

/** Readable message for a failed call, including field-level details. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const d = Array.isArray(e.details) ? e.details.map((x: any) => x.message ?? (x.path ? `${x.path.join('.')}: ${x.message}` : String(x))) : [];
    return d.length ? `${e.message}: ${d.join('; ')}` : e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export const STATUS: Record<string, { label: string; color: string }> = {
  available: { label: 'Available', color: 'green' },
  in_use: { label: 'In use', color: 'blue' },
  under_maintenance: { label: 'Under maintenance', color: 'orange' },
  in_transit: { label: 'In transit', color: 'purple' },
  lost: { label: 'Lost', color: 'red' },
  disposed: { label: 'Disposed', color: 'default' },
};

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'System admin', asset_manager: 'Asset manager', finance: 'Finance', maintenance_manager: 'Maintenance manager',
  technician: 'Technician', approver: 'Department head / approver', fleet_manager: 'Fleet manager', it_admin: 'IT admin',
  employee: 'Employee', auditor: 'Auditor',
};

export const can = {
  manageConfig: (r?: Role) => r === 'admin',
  manageMasters: (r?: Role) => r === 'admin' || r === 'asset_manager',
  writeAssets: (r?: Role) => !!r && ['admin', 'asset_manager', 'fleet_manager', 'it_admin'].includes(r),
  dispose: (r?: Role) => !!r && ['admin', 'asset_manager', 'finance'].includes(r),
  uploadDocs: (r?: Role) => !!r && ['admin', 'asset_manager', 'fleet_manager', 'it_admin', 'finance', 'maintenance_manager'].includes(r),
  setMaintenance: (r?: Role) => !!r && ['admin', 'asset_manager', 'maintenance_manager', 'technician', 'fleet_manager', 'it_admin'].includes(r),
  manageMaintenance: (r?: Role) => !!r && ['admin', 'asset_manager', 'maintenance_manager', 'fleet_manager', 'it_admin'].includes(r),
  doMaintenance: (r?: Role) => !!r && ['admin', 'asset_manager', 'maintenance_manager', 'fleet_manager', 'it_admin', 'technician'].includes(r),
  requestMaintenance: (r?: Role) => !!r && r !== 'auditor',
  viewFinance: (r?: Role) => !!r && ['admin', 'asset_manager', 'finance', 'auditor', 'approver'].includes(r),
  manageFinance: (r?: Role) => r === 'admin' || r === 'finance',
  viewFleet: (r?: Role) => !!r && !['employee'].includes(r),
  manageFleet: (r?: Role) => !!r && ['admin', 'asset_manager', 'fleet_manager'].includes(r),
};

export const DEP_METHOD: Record<string, string> = {
  straight_line: 'Straight line (SLM)', wdv: 'Written down value (WDV)', units_of_production: 'Units of production', none: 'Not depreciated',
};

/** Download a file from the API (CSV exports) with the signed-in user's token. */
export async function download(path: string, fallbackName: string) {
  const res = await fetch(`/api${path}`, { headers: { authorization: `Bearer ${getToken()}` } });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error ?? res.statusText, data?.details, data);
  }
  const name = res.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? fallbackName;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const WO_STATUS: Record<string, { label: string; color: string }> = {
  requested: { label: 'Requested', color: 'purple' },
  open: { label: 'Open', color: 'blue' },
  in_progress: { label: 'In progress', color: 'orange' },
  on_hold: { label: 'On hold', color: 'gold' },
  completed: { label: 'Completed', color: 'green' },
  closed: { label: 'Closed', color: 'default' },
  cancelled: { label: 'Cancelled', color: 'default' },
};
export const UNFINISHED = ['requested', 'open', 'in_progress', 'on_hold'];

export const PRIORITY: Record<string, { label: string; color: string }> = {
  critical: { label: 'Critical', color: 'red' },
  high: { label: 'High', color: 'volcano' },
  medium: { label: 'Medium', color: 'blue' },
  low: { label: 'Low', color: 'default' },
};

export const WO_TYPE: Record<string, string> = {
  preventive: 'Preventive', corrective: 'Corrective', breakdown: 'Breakdown', inspection: 'Inspection', calibration: 'Calibration',
};

export const UNIT_LABEL: Record<string, string> = { day: 'days', week: 'weeks', month: 'months', year: 'years' };

export const money = (v: unknown, cur = 'INR') =>
  v === null || v === undefined || v === '' ? '' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(Number(v));
