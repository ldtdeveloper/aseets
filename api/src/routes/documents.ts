import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { z } from 'zod';
import { one, query } from '../db.js';
import { can, requireAuth, requireRole } from '../auth.js';
import { badRequest, notFound } from '../errors.js';
import { config } from '../config.js';

fs.mkdirSync(config.uploadDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (_req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

export const DOC_TYPES = ['invoice', 'warranty', 'insurance', 'registration', 'permit', 'title_deed', 'lease',
  'certificate', 'calibration', 'license', 'manual', 'photo', 'other'] as const;

documentsRouter.post('/assets/:id/documents', requireRole(can.uploadDocs), upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('Attach a file');
  const b = z.object({
    doc_type: z.enum(DOC_TYPES),
    expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
  }).parse(req.body);
  const asset = await one('SELECT id FROM asset WHERE id = $1', [req.params.id]);
  if (!asset) { fs.rmSync(req.file.path, { force: true }); throw notFound('Asset not found'); }
  const d = await one(`INSERT INTO document (asset_id, doc_type, file_name, stored_name, mime_type, size_bytes, expiry_date, uploaded_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, doc_type, file_name, expiry_date, uploaded_at`,
    [asset.id, b.doc_type, req.file.originalname, req.file.filename, req.file.mimetype, req.file.size, b.expiry_date ?? null, req.user!.id]);
  await query('INSERT INTO asset_event (asset_id, event_type, actor_id, data) VALUES ($1,$2,$3,$4)',
    [asset.id, 'document_added', req.user!.id, JSON.stringify({ doc_type: b.doc_type, file_name: req.file.originalname })]);
  res.status(201).json(d);
});

documentsRouter.get('/documents/:id/download', async (req, res) => {
  const d = await one(`SELECT d.*, a.custodian_id FROM document d JOIN asset a ON a.id = d.asset_id WHERE d.id = $1`, [req.params.id]);
  if (!d || (req.user!.role === 'employee' && d.custodian_id !== req.user!.id)) throw notFound('Document not found');
  res.download(path.resolve(config.uploadDir, d.stored_name), d.file_name);
});
