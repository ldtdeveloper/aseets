import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { errorHandler } from './errors.js';
import { authRouter, usersRouter } from './routes/auth.js';
import { mastersRouter } from './routes/masters.js';
import { categoriesRouter } from './routes/categories.js';
import { assetsRouter } from './routes/assets.js';
import { documentsRouter } from './routes/documents.js';
import { dashboardRouter } from './routes/dashboard.js';
import { maintenanceRouter } from './routes/maintenance.js';
import { financeRouter } from './routes/finance.js';
import { ingestRouter, telematicsRouter } from './routes/telematics.js';
import { notificationsRouter } from './routes/notifications.js';

export function createApp() {
  const app = express();
  app.use(cors({ origin: config.corsOrigin }));
  app.use(express.json({ limit: '10mb' }));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  // GPS providers sign in with an API key, so this goes before the routers that require a user token
  app.use('/api', ingestRouter);
  // auth first: the other routers require a token for everything
  app.use('/api', authRouter);
  for (const r of [usersRouter, mastersRouter, categoriesRouter, assetsRouter, documentsRouter, dashboardRouter, maintenanceRouter, financeRouter, telematicsRouter, notificationsRouter]) app.use('/api', r);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}
