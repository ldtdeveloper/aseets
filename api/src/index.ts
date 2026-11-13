import { config } from './config.js';
import { seed } from './seed.js';
import { createApp } from './app.js';
import { generateDueWorkOrders } from './routes/maintenance.js';
import { drainExports } from './integrations.js';
import { checkOffline, simulatorTick, telematicsSettings } from './telematics.js';
import { demoTelematics } from './demo.js';
import { scanNotifications, sendPendingEmails } from './notifications.js';

// Applies migrations, then adds the standard categories and the first admin if missing.
await seed({ demo: process.env.SEED_DEMO === 'true' });
createApp().listen(config.port, () => console.log(`Asset API listening on :${config.port}`));

// Preventive maintenance: raise work orders for due plans now and then every hour.
const generate = () => generateDueWorkOrders()
  .then((w) => w.length && console.log(`created ${w.length} preventive work order(s)`))
  .catch((e) => console.error('work order generation failed', e));
generate();
setInterval(generate, 60 * 60 * 1000);

// Journals waiting for SAP / ERPNext (only ever queued when an integration is switched on and configured).
setInterval(() => drainExports().catch((e) => console.error('journal export failed', e)), 60 * 1000);

// GPS: the simulator (when switched on) reports every 30 seconds; trackers that go quiet are marked offline.
setInterval(async () => {
  try { if ((await telematicsSettings()).simulator_enabled) await simulatorTick(); } catch (e) { console.error('simulator failed', e); }
}, 30 * 1000);
setInterval(() => checkOffline().catch((e) => console.error('offline check failed', e)), 60 * 1000);
if (process.env.SEED_DEMO === 'true') demoTelematics().catch((e) => console.error('demo telematics failed', e));

// Notifications: look for due events at start-up and every hour; e-mail copies go out every minute (only with SMTP set up).
const scan = () => scanNotifications().then((n) => n && console.log(`${n} notification(s) created`)).catch((e) => console.error('notification scan failed', e));
setTimeout(scan, 5000);
setInterval(scan, 60 * 60 * 1000);
setInterval(() => sendPendingEmails().catch((e) => console.error('notification e-mail failed', e)), 60 * 1000);
