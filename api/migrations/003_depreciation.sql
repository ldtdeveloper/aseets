-- Phase 3: depreciation (company and income tax books), revaluation, journals and ERP posting

-- Settings that are one JSON document each: 'finance', 'integrations'.
CREATE TABLE app_setting (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid REFERENCES app_user(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Income Tax block rate (WDV) and GL accounts per category; blank accounts fall back to the finance defaults.
ALTER TABLE asset_category
  ADD COLUMN tax_rate_percent numeric(5,2) NOT NULL DEFAULT 15 CHECK (tax_rate_percent BETWEEN 0 AND 100),
  ADD COLUMN gl_asset         text,
  ADD COLUMN gl_accum_dep     text,
  ADD COLUMN gl_dep_expense   text;

-- Income Tax Act block rates for the standard categories.
UPDATE asset_category SET tax_rate_percent = CASE
  WHEN code IN ('HIT','SIT') THEN 40
  WHEN code = 'BLP' THEN 40      -- temporary structures
  WHEN code IN ('BLD','FNF') THEN 10
  WHEN code = 'LND' THEN 0
  ELSE 15 END;

-- Per-asset overrides of the category's depreciation, and units-of-production settings.
ALTER TABLE asset
  ADD COLUMN dep_method          text CHECK (dep_method IN ('straight_line','wdv','units_of_production','none')),
  ADD COLUMN useful_life_months  integer CHECK (useful_life_months > 0),
  ADD COLUMN salvage_percent     numeric(5,2) CHECK (salvage_percent BETWEEN 0 AND 100),
  ADD COLUMN uop_meter_key       text,
  ADD COLUMN uop_total_units     numeric(14,2) CHECK (uop_total_units > 0),
  ADD COLUMN uop_start_reading   numeric(14,2),
  ADD COLUMN disposal_book_value numeric(18,2),
  ADD COLUMN disposal_gain_loss  numeric(18,2);

-- Revaluation (Ind AS 16, elimination method): from `revaluation_date` the asset is carried at `new_value`
-- and depreciated over its remaining life; the accumulated depreciation up to then is eliminated.
CREATE TABLE asset_revaluation (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id         uuid NOT NULL REFERENCES asset(id),
  revaluation_date date NOT NULL,
  gross_before     numeric(18,2) NOT NULL,
  accum_before     numeric(18,2) NOT NULL,
  book_before      numeric(18,2) NOT NULL,
  new_value        numeric(18,2) NOT NULL CHECK (new_value >= 0),
  surplus          numeric(18,2) NOT NULL,
  valuer           text,
  reason           text,
  created_by       uuid REFERENCES app_user(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, revaluation_date)
);

-- A monthly run of the company book. Drafts can be recalculated or deleted; posted runs are locked
-- and can only be reversed (latest first).
CREATE TABLE depreciation_run (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_start date NOT NULL,
  period_end   date NOT NULL,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','reversed')),
  total        numeric(18,2) NOT NULL DEFAULT 0,
  asset_count  integer NOT NULL DEFAULT 0,
  warnings     jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by   uuid REFERENCES app_user(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  posted_by    uuid REFERENCES app_user(id),
  posted_at    timestamptz,
  reversed_by  uuid REFERENCES app_user(id),
  reversed_at  timestamptz,
  reverse_reason text
);
CREATE UNIQUE INDEX depreciation_run_one_live_per_period ON depreciation_run(period_start) WHERE status <> 'reversed';

CREATE TABLE depreciation_entry (
  id          bigserial PRIMARY KEY,
  run_id      uuid NOT NULL REFERENCES depreciation_run(id) ON DELETE CASCADE,
  asset_id    uuid NOT NULL REFERENCES asset(id),
  amount      numeric(18,2) NOT NULL,
  accum_after numeric(18,2) NOT NULL,
  book_after  numeric(18,2) NOT NULL,
  method      text NOT NULL,
  UNIQUE (run_id, asset_id)
);
CREATE INDEX depreciation_entry_asset_idx ON depreciation_entry(asset_id);

-- Journals sent (or waiting to be sent) to SAP S/4HANA or ERPNext. Failed sends are retried with back-off.
CREATE TABLE journal_export (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          uuid NOT NULL REFERENCES depreciation_run(id),
  target          text NOT NULL CHECK (target IN ('sap','erpnext')),
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','posted','failed','cancelled')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  external_ref    text,
  created_by      uuid REFERENCES app_user(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX journal_export_one_active ON journal_export(run_id, target) WHERE status IN ('queued','sending','posted');
