import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const notFound = (what = 'Not found') => new HttpError(404, what);
export const forbidden = () => new HttpError(403, 'You do not have permission for this action');

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
  if (err instanceof ZodError) return res.status(400).json({ error: 'Invalid input', details: err.issues });
  if (err?.code === '23505') return res.status(409).json({ error: 'Duplicate value', details: err.detail });
  if (err?.code === '22P02') return res.status(400).json({ error: 'Invalid identifier or value', details: err.message });
  if (err?.code === '23503') return res.status(400).json({ error: 'Referenced record does not exist', details: err.detail });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}
