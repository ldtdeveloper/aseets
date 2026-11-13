import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { forbidden, HttpError } from './errors.js';

export type Role =
  | 'admin' | 'asset_manager' | 'finance' | 'maintenance_manager' | 'technician'
  | 'approver' | 'fleet_manager' | 'it_admin' | 'employee' | 'auditor';

export const ROLES: Role[] = ['admin', 'asset_manager', 'finance', 'maintenance_manager', 'technician',
  'approver', 'fleet_manager', 'it_admin', 'employee', 'auditor'];

export interface AuthUser { id: string; email: string; name: string; role: Role }

declare global {
  namespace Express { interface Request { user?: AuthUser } }
}

/** Who may do what. Read access is open to every signed-in user (employees see only their own assets). */
export const can = {
  manageConfig: ['admin'] as Role[],
  manageMasters: ['admin', 'asset_manager'] as Role[],
  writeAssets: ['admin', 'asset_manager', 'fleet_manager', 'it_admin'] as Role[],
  dispose: ['admin', 'asset_manager', 'finance'] as Role[],
  uploadDocs: ['admin', 'asset_manager', 'fleet_manager', 'it_admin', 'finance', 'maintenance_manager'] as Role[],
  setMaintenance: ['admin', 'asset_manager', 'maintenance_manager', 'technician', 'fleet_manager', 'it_admin'] as Role[],
  /** Plans, accepting requests, assigning, closing and cancelling work orders. */
  manageMaintenance: ['admin', 'asset_manager', 'maintenance_manager', 'fleet_manager', 'it_admin'] as Role[],
  /** Carrying out work orders: start, hold, log labour and parts, complete. Technicians only on their own. */
  doMaintenance: ['admin', 'asset_manager', 'maintenance_manager', 'fleet_manager', 'it_admin', 'technician'] as Role[],
  /** Raising a maintenance request. Employees only for assets they hold. */
  requestMaintenance: ['admin', 'asset_manager', 'finance', 'maintenance_manager', 'technician', 'approver',
    'fleet_manager', 'it_admin', 'employee'] as Role[],
  /** Depreciation, book values and finance reports. */
  viewFinance: ['admin', 'asset_manager', 'finance', 'auditor', 'approver'] as Role[],
  /** Finance settings, integrations, depreciation runs, revaluation. */
  manageFinance: ['admin', 'finance'] as Role[],
  /** Live map, trips, geofences, alerts, utilisation. */
  viewFleet: ['admin', 'asset_manager', 'fleet_manager', 'maintenance_manager', 'it_admin', 'approver', 'auditor', 'finance', 'technician'] as Role[],
  /** Trackers, API keys, geofences, telematics settings, simulator. */
  manageFleet: ['admin', 'asset_manager', 'fleet_manager'] as Role[],
};

export function signToken(u: AuthUser) {
  return jwt.sign(u, config.jwtSecret, { expiresIn: '12h' });
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (req.query.token as string | undefined);
  if (!token) return next(new HttpError(401, 'Sign in required'));
  try {
    const p = jwt.verify(token, config.jwtSecret) as AuthUser;
    req.user = { id: p.id, email: p.email, name: p.name, role: p.role };
    next();
  } catch {
    next(new HttpError(401, 'Session expired, please sign in again'));
  }
}

export const requireRole = (roles: Role[]) => (req: Request, _res: Response, next: NextFunction) =>
  req.user && roles.includes(req.user.role) ? next() : next(forbidden());
