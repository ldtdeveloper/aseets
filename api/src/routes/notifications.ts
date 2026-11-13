import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../db.js';
import { can, requireAuth, requireRole } from '../auth.js';
import { badRequest } from '../errors.js';
import { encrypt, MASK } from '../integrations.js';
import { clearSmtpCache, DEFAULT_SMTP, mailer, message, smtpReady, smtpSettings, TYPES } from '../notifications.js';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

/** My notifications, newest first. */
notificationsRouter.get('/notifications', async (req, res) => {
  const q = req.query as Record<string, string>;
  const where = ['n.user_id = $1'];
  const params: unknown[] = [req.user!.id];
  if (q.unread === 'true') where.push('n.read_at IS NULL');
  if (q.type) { params.push(q.type.split(',')); where.push(`n.type = ANY($${params.length})`); }
  const pageSize = Math.min(Number(q.page_size ?? 30) || 30, 200);
  const page = Math.max(Number(q.page ?? 1) || 1, 1);
  const w = where.join(' AND ');
  const [count] = await query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE n.read_at IS NULL)::int AS unread FROM notification n WHERE ${w}`, params);
  const rows = await query(`SELECT n.id, n.type, n.severity, n.title, n.body, n.link, n.created_at, n.read_at, n.email_status
    FROM notification n WHERE ${w} ORDER BY n.created_at DESC, n.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params);
  res.json({ ...count, page, page_size: pageSize, rows });
});

/** For the bell: unread count and the latest few. */
notificationsRouter.get('/notifications/summary', async (req, res) => {
  const [c] = await query(`SELECT count(*)::int AS unread FROM notification WHERE user_id = $1 AND read_at IS NULL`, [req.user!.id]);
  const latest = await query(`SELECT id, type, severity, title, body, link, created_at, read_at FROM notification WHERE user_id = $1
    ORDER BY created_at DESC, id DESC LIMIT 8`, [req.user!.id]);
  res.json({ unread: c.unread, latest });
});

notificationsRouter.post('/notifications/read', async (req, res) => {
  const b = z.object({ ids: z.array(z.coerce.number().int()).max(1000).optional(), all: z.boolean().optional(), unread: z.boolean().optional() }).parse(req.body);
  if (!b.all && !b.ids?.length) throw badRequest('Choose notifications');
  const r = b.unread
    ? await query(`UPDATE notification SET read_at = NULL WHERE user_id = $1 AND id = ANY($2) RETURNING id`, [req.user!.id, b.ids])
    : await query(`UPDATE notification SET read_at = now() WHERE user_id = $1 AND read_at IS NULL ${b.all ? '' : 'AND id = ANY($2)'} RETURNING id`,
      b.all ? [req.user!.id] : [req.user!.id, b.ids]);
  res.json({ updated: r.length });
});

notificationsRouter.get('/notifications/preferences', async (req, res) => {
  const prefs = new Map((await query('SELECT type, in_app, email FROM notification_pref WHERE user_id = $1', [req.user!.id])).map((p) => [p.type, p]));
  res.json({
    email_available: smtpReady(await smtpSettings()),
    email: req.user!.email,
    types: Object.entries(TYPES).map(([type, t]) => ({ type, label: t.label, group: t.group, in_app: prefs.get(type)?.in_app ?? true, email: prefs.get(type)?.email ?? t.email })),
  });
});

notificationsRouter.put('/notifications/preferences', async (req, res) => {
  const b = z.object({ types: z.array(z.object({ type: z.string(), in_app: z.boolean(), email: z.boolean() })).max(100) }).parse(req.body);
  for (const t of b.types) {
    if (!(t.type in TYPES)) throw badRequest(`Unknown notification type ${t.type}`);
    await query(`INSERT INTO notification_pref (user_id, type, in_app, email) VALUES ($1,$2,$3,$4)
      ON CONFLICT (user_id, type) DO UPDATE SET in_app = EXCLUDED.in_app, email = EXCLUDED.email`, [req.user!.id, t.type, t.in_app, t.email]);
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------- SMTP (admin)

notificationsRouter.get('/settings/smtp', requireRole(can.manageConfig), async (_req, res) => {
  const s = await smtpSettings();
  res.json({ ...s, password: s.password ? MASK : undefined, ready: smtpReady(s) });
});

notificationsRouter.put('/settings/smtp', requireRole(can.manageConfig), async (req, res) => {
  const b = z.object({
    enabled: z.boolean(), host: z.string().trim().max(200), port: z.number().int().min(1).max(65535), secure: z.boolean(),
    username: z.string().trim().max(200).nullish().transform((v) => v || undefined), password: z.string().max(500).nullish(),
    from_name: z.string().trim().max(100).default('Parisampat'), from_email: z.string().trim().max(200).refine((v) => v === '' || /^[^@\s]+@[^@\s]+$/.test(v), 'Not an e-mail address'),
    app_url: z.string().trim().max(300).refine((v) => v === '' || /^https?:\/\/\S+$/i.test(v), 'Use a full http(s):// address').default(''),
  }).parse({ ...DEFAULT_SMTP, ...req.body });
  if (b.enabled && (!b.host || !b.from_email)) throw badRequest('Give the SMTP server and the sender address before switching e-mail on');
  const cur = await smtpSettings();
  const password = b.password === MASK ? cur.password : b.password ? encrypt(b.password) : undefined;
  await query(`INSERT INTO app_setting (key, value, updated_by) VALUES ('smtp', $1, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
  [JSON.stringify({ ...b, password }), req.user!.id]);
  clearSmtpCache();
  const s = await smtpSettings();
  res.json({ ...s, password: s.password ? MASK : undefined, ready: smtpReady(s) });
});

/** Sends one e-mail to the signed-in admin, only when asked. */
notificationsRouter.post('/settings/smtp/test', requireRole(can.manageConfig), async (req, res) => {
  const s = await smtpSettings();
  if (!s.host || !s.from_email) throw badRequest('Save the SMTP server and sender address first');
  const me = await one('SELECT email FROM app_user WHERE id = $1', [req.user!.id]);
  try {
    await mailer(s).sendMail(message(s, me.email, 'Parisampat test e-mail', 'If you can read this, e-mail notifications are working.', '/notifications'));
    res.json({ ok: true, message: `Sent to ${me.email}` });
  } catch (e: any) {
    res.json({ ok: false, message: `Could not send: ${e.message}` });
  }
});
