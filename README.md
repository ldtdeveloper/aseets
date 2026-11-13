# Parisampat (परिसम्पत्) — asset management

*Parisampat* is Sanskrit for assets. The brand mark is in `web/public/parisampat-mark.svg`; the wordmark is the
`Logo` component in `web/src/components/Logo.tsx` (Poppins and Tiro Devanagari Sanskrit, self-hosted).

## Phase 1 (core register)

One register for every type of asset: Vehicles, Heavy Equipment, Plant and Machinery, Industrial Equipment,
Buildings, Building Portable, Land, Furniture and Fixtures, Office Equipment, Hardware IT and Software IT.
Every asset shares the same core fields; each category adds its own fields through an admin-defined,
versioned attribute template stored as validated JSONB.

## What Phase 1 includes

- **Categories and template builder**: 11 categories seeded with starter fields (plus Vehicles › Cars and Trucks as
  sub-categories that inherit the parent's fields). Admins add, reorder and remove fields (text, number with unit,
  date, dropdown, multi-choice, yes/no, GPS point, map boundary, …). Saving creates a new template version.
- **Asset register**: dynamic forms per category, server-side validation (JSON Schema), automatic asset numbers
  (`VEH-00001`), search across any field, filters by category, status, location and per-category fields.
- **Tags**: every asset gets a QR code and a 96-bit RFID EPC (or enter a pre-encoded EPC). Printable label sheets.
  Scan page works with USB/Bluetooth QR or RFID readers, and with the phone camera where supported.
- **Lifecycle**: assign to a person or department, return, transfer (location/department), maintenance in/out,
  mark lost/found, dispose. Every action is written to an append-only history.
- **Documents**: upload invoices, insurance, title deeds, certificates, with expiry dates.
- **Dashboard**: totals by category, status and location; everything due or expiring (insurance, permits,
  calibrations, AMCs, leases, warranties, documents) in the next 30/60/90 days.
- **Bulk import**: CSV per category with a downloadable template; every row is checked and nothing is saved
  unless all rows are valid.
- **Users and roles**: admin, asset manager, finance, maintenance manager, technician, approver, fleet manager,
  IT admin, employee (sees only their own assets), auditor.
- **Locations** (site › building › floor › room) and **departments / cost centres**.

## What Phase 2 adds (maintenance)

- **Maintenance plans**: preventive, inspection and calibration schedules per asset, by time (every N days / weeks /
  months / years), by meter (every N km, engine hours, running hours…) or both, whichever comes first. One plan can
  be put on many assets at once. Each plan carries a checklist, default technician, vendor, estimates and lead times.
- **Automatic work orders**: every hour (and on demand) the API raises a work order for each plan that is due, at
  most one open order per plan. Completing it counts the next service from that date and meter reading.
- **Work orders**: requested → open → in progress ⇄ on hold → completed → closed (or cancelled / rejected). Anyone can
  request maintenance (employees for assets they hold); maintenance managers accept, assign, verify and close;
  technicians work only on orders assigned to them. Checklists with required steps, labour (hours × rate), parts,
  vendor cost, cause of failure, downtime, comments and a full activity log.
- **Asset status follows the work**: starting a work order puts the asset under maintenance; completing or cancelling
  it puts the asset back (in use if someone holds it, otherwise available). An asset with open work orders cannot
  be disposed, and disposal deactivates its plans.
- **Meter readings**: recorded by hand or when completing a work order; kept as a history and never allowed to go
  backwards. Meters are number fields whose key contains odometer, hours, meter, reading, cycles or ends in `_km`.
- **Asset page → Maintenance tab**: meters, plans, work orders, maintenance cost (12 months / all time), downtime and
  breakdowns. **Dashboard**: requests to review, open, overdue and my work orders; services due appear in
  "Due or expiring".

## What Phase 3 adds (depreciation and accounting)

- **Two books.** Company book (Companies Act, Schedule II): straight line, WDV (rate = 1 − (salvage ÷ cost)^(1/life))
  or units of production on a meter, using each category's useful life and salvage %, overridable per asset.
  Income Tax book: block of assets, WDV at the block rate, half rate when put to use for less than 180 days in the
  year, sale proceeds reduce the block (short-term capital gain or loss when the block goes negative or ends).
- **Monthly runs.** Calculate a month as a draft, check it, post it. Each run charges what is due to the end of its
  month minus what earlier posted runs charged, so the first run catches up from capitalisation. Posted months are
  locked (no back-dated disposals or revaluations); the latest run can be reversed.
- **Disposal** stops depreciation the day before the disposal date and records book value and gain or loss.
- **Revaluation** of land and buildings (Ind AS 16, elimination method): carried at the new value from the
  revaluation date, depreciated over the remaining life; the surplus goes to the revaluation reserve.
- **Journals** per run: depreciation by category and cost centre, disposals and revaluations, with GL accounts set
  per category (Finance settings). Download as CSV, in an SAP S/4HANA layout or as an ERPNext Journal Entry import.
- **Integrations** (Settings › Integrations): SAP S/4HANA cloud or on-premise (posting through the Journal Entry –
  Post SOAP service, connection test through OData; basic or OAuth 2.0 client credentials) and ERPNext (REST API with
  API key and secret; draft or submitted). "Test connection" on each. Journals are sent from a posted run, or
  automatically on posting, through a queue that retries failed sends after 2, 4, 8, 16 and 32 minutes. Nothing is
  sent unless an integration is switched on and complete. Secrets are stored encrypted with a key derived from JWT_SECRET.
- **Reports** (Finance reports): fixed asset schedule per category (gross block, accumulated depreciation and net
  block, with additions, revaluation and deletions), depreciation by category / department / cost centre, asset
  register with book values on any date, Income Tax depreciation by block. All export to CSV.

Defaults (Finance settings): financial year April–March, pro-rata by days (or by months), half-rate threshold 180
days, Income Tax rates computers / software / temporary structures 40%, buildings and furniture 10%, land 0%,
others 15%. Check the SAP posting path and field mapping against your system before switching posting on, and
the Income Tax opening WDV against your tax records for assets bought before this register was started.

## What Phase 4 adds (GPS / telematics)

- **Data intake for any GPS provider**: `POST /api/telematics/ingest` with header `x-api-key` (keys are created in
  GPS settings and shown once) and `{"positions":[{"device_id","ts","lat","lng","speed_kmh","heading","ignition",
  "odometer_km","engine_hours","tamper"}]}`. Unknown device IDs are registered for linking to an asset; duplicates
  are ignored; late data is kept as history without moving the live state back.
- **Simulator** (GPS settings): simulated trackers drive round each asset's location during working hours
  (vehicles on the road, equipment on site), report every 30 seconds and can fill in past days. The demo data has
  four (truck, car, excavator, crane), three geofences and three days of history.
- **Live map** (OpenStreetMap): every tracked asset coloured by status (moving, idling, stopped, offline), geofences,
  refreshes every 15 seconds. **Trip history**: a day's route with trips, stops, alerts and a time slider.
- **Geofences**: circles or polygons drawn on the map, for all or selected assets, alerting on leaving and/or entering.
- **Alerts** (on screen, acknowledge one or all): overspeed, idling past a limit, geofence leave/enter, use outside
  working hours, tracker offline, tamper / power cut. Limits and working hours in GPS settings.
- **Automatic meters**: odometer and engine hours from GPS update the asset (every 6 hours), so maintenance plans
  raise work orders on their own and units-of-production depreciation uses real usage.
- **Utilisation report**: engine, moving and idle hours, distance, days used and utilisation against working hours,
  with CSV export. Dashboard: "Fleet now" map, status counts and open alerts.

Map tiles come from tile.openstreetmap.org (fine for light use; for heavy use run your own tile server or use a
commercial OpenStreetMap tile provider and change the URL in `web/src/components/FleetMap.tsx`).

## Notifications

A bell in the header (unread count, latest notifications) and a Notifications page (filter, mark read / unread).
Events are found by a scan at start-up and every hour, plus at the moment things happen, and each event reaches each
person only once:

| Notification | Goes to |
| --- | --- |
| Service due / overdue (maintenance plans, by date or meter) | plan's technician, maintenance managers (+ fleet manager for vehicles) |
| Work order assigned to me · overdue | the assignee (+ maintenance managers when overdue) |
| Maintenance request raised (and a reminder after 2 days) | maintenance managers |
| My request completed / rejected | the person who raised it |
| Compliance expiring in 30 and 7 days, on the day, and once expired (template expiry fields, warranty, documents) | admins, asset managers, the custodian (+ fleet manager for vehicles, IT admin for IT) |
| Asset assigned to me · returned · return overdue | the person · asset managers when overdue |
| GPS alerts (overspeed, geofence, offline, out of hours, tamper) | fleet managers |
| Depreciation to calculate / ready to post · posted · ERP journal failed | finance (+ admin) |

Everyone chooses per type whether they want it in the app and by e-mail (Notifications › Settings), and can switch on
browser pop-ups. E-mail copies are sent only when an admin has set up SMTP (Users › E-mail (SMTP)); nothing is sent
otherwise. Spare-part stock alerts will come with a parts inventory (not built yet).

## Stack

PostgreSQL 16 · Node.js 22 + Express + TypeScript (`api/`) · React + Ant Design + Vite (`web/`) · Docker Compose for on-premise.

## Run on your own server (Docker)

```bash
cp .env.example .env      # set real passwords and a long JWT_SECRET
docker compose up -d --build
# open http://<server>:8080 and sign in with ADMIN_EMAIL / ADMIN_PASSWORD
```

Add `SEED_DEMO=true` to `.env` the first time if you want sample assets, locations and users.
Back up the `db-data` and `uploads` volumes.

## Run for development

```bash
# PostgreSQL running locally with a database "assets" owned by user "assets" (password "assets")
cd api && npm install && npm run seed -- --demo && npm run dev     # API on :4000
cd web && npm install && npm run dev                                 # UI on :5173
npm test   # in api/: end-to-end API tests against the database
```

Demo sign-ins (with demo data): `admin@example.com` / `admin12345`; `manager@`, `finance@`, `itadmin@`,
`fleet@`, `maint@` (maintenance manager), `tech@` (technician), `employee@example.com` / `demo12345`. Change these before real use.

## Data model

| Table | Purpose |
| --- | --- |
| `asset_category` | Categories and sub-categories, number prefix, depreciation defaults, tracking mode |
| `attribute_template` | Versioned field definitions per category |
| `asset` | One row per asset; core columns + `attributes` JSONB (GIN-indexed) |
| `location`, `department`, `app_user` | Masters |
| `assignment` | Who holds the asset, from when to when, condition out/in |
| `asset_event` | Append-only history of every action |
| `document` | Files attached to assets, with expiry dates |
| `maintenance_plan` | Preventive schedule per asset: interval and/or meter, last done, next due, checklist |
| `work_order` | Maintenance jobs (preventive, corrective, breakdown, inspection, calibration) and their state |
| `work_order_labour`, `work_order_part` | Hours and parts booked to a work order |
| `work_order_event` | Append-only history and comments of a work order |
| `meter_reading` | Every meter reading (odometer, hours…) with its source |
| `depreciation_run`, `depreciation_entry` | Monthly company-book runs and the charge per asset |
| `asset_revaluation` | Revaluations of land and buildings |
| `journal_export` | Journals queued for or posted to SAP / ERPNext |
| `app_setting` | Finance settings and integration settings (secrets encrypted) |
| `telematics_source`, `gps_device` | GPS providers (hashed API keys, or the simulator) and trackers linked to assets |
| `gps_position`, `asset_telemetry` | Every GPS position, and the latest state per tracked asset |
| `geofence`, `geofence_asset` | Geofences and the assets they apply to |
| `telematics_alert` | GPS alerts and who acknowledged them |

## Next phases

2. ~~Maintenance plans and work orders~~ (done); mobile app for audits and technicians still to come
3. ~~Depreciation engine (straight line, WDV, units of production; company and tax books), journals to SAP S/4HANA / ERPNext~~ (done)
4. ~~GPS / telematics (vendor-neutral adapter), live map, geofences, automatic odometer and engine hours~~ (done, with a simulator; connect your provider in GPS settings)
5. IT discovery and license compliance; land map and lease schedules
6. SAP S/4HANA and ERPNext connectors, approvals, analytics
