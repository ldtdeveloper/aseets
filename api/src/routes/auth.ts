import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { one, query } from '../db.js';
import { can, requireAuth, requireRole, ROLES, signToken, type AuthUser } from '../auth.js';
import { HttpError, notFound } from '../errors.js';

export const authRouter = Router();

authRouter.post('/auth/login', async (req, res) => {
  const { email, password } = z.object({ email: z.string(), password: z.string() }).parse(req.body);
  const u = await one('SELECT * FROM app_user WHERE lower(email) = lower($1) AND active', [email]);
  if (!u || !(await bcrypt.compare(password, u.password_hash))) throw new HttpError(401, 'Wrong email or password');
  const user: AuthUser = { id: u.id, email: u.email, name: u.name, role: u.role };
  res.json({ token: signToken(user), user });
});

authRouter.get('/auth/me', requireAuth, (req, res) => res.json(req.user));

export const usersRouter = Router();
usersRouter.use(requireAuth);

const USER_COLS = `u.id, u.email, u.name, u.role, u.department_id, u.employee_code, u.active, d.name AS department_name`;

usersRouter.get('/users', async (_req, res) => {
  res.json(await query(`SELECT ${USER_COLS} FROM app_user u LEFT JOIN department d ON d.id = u.department_id ORDER BY u.name`));
});

const userBody = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  role: z.enum(ROLES as [string, ...string[]]),
  department_id: z.string().uuid().nullish(),
  employee_code: z.string().nullish(),
  active: z.boolean().optional(),
  password: z.string().min(8).optional(),
});

usersRouter.post('/users', requireRole(can.manageConfig), async (req, res) => {
  const b = userBody.extend({ password: z.string().min(8) }).parse(req.body);
  const hash = await bcrypt.hash(b.password, 10);
  const u = await one(`INSERT INTO app_user (email, name, role, department_id, employee_code, password_hash)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [b.email, b.name, b.role, b.department_id ?? null, b.employee_code ?? null, hash]);
  res.status(201).json(u);
});

usersRouter.put('/users/:id', requireRole(can.manageConfig), async (req, res) => {
  const b = userBody.parse(req.body);
  const hash = b.password ? await bcrypt.hash(b.password, 10) : null;
  const u = await one(`UPDATE app_user SET email=$2, name=$3, role=$4, department_id=$5, employee_code=$6,
      active=COALESCE($7, active), password_hash=COALESCE($8, password_hash) WHERE id=$1 RETURNING id`,
    [req.params.id, b.email, b.name, b.role, b.department_id ?? null, b.employee_code ?? null, b.active ?? null, hash]);
  if (!u) throw notFound('User not found');
  res.json(u);
});
