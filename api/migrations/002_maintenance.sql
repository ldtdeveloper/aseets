-- Phase 2: maintenance plans, work orders and meter readings

-- Every reading of a meter attribute (odometer, engine hours, running hours, ...).
-- The asset's attribute always holds the latest value; this keeps the history.
CREATE TABLE meter_reading (
  id          bigserial PRIMARY KEY,
  asset_id    uuid NOT NULL REFERENCES asset(id),
  meter_key   text NOT NULL,
  value       numeric(14,2) NOT NULL,
  read_at     timestamptz NOT NULL DEFAULT now(),
  source      text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','work_order','import','telematics')),
  recorded_by uuid REFERENCES app_user(id),
  notes       text
);
CREATE INDEX meter_reading_asset_idx ON meter_reading(asset_id, meter_key, read_at DESC);

-- Preventive maintenance for one asset: by calendar, by meter, or both (whichever comes first).
CREATE TABLE maintenance_plan (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id         uuid NOT NULL REFERENCES asset(id),
  name             text NOT NULL,
  description      text,
  wo_type          text NOT NULL DEFAULT 'preventive' CHECK (wo_type IN ('preventive','inspection','calibration')),
  priority         text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  interval_value   integer CHECK (interval_value > 0),
  interval_unit    text CHECK (interval_unit IN ('day','week','month','year')),
  meter_key        text,
  meter_interval   numeric(14,2) CHECK (meter_interval > 0),
  start_date       date NOT NULL DEFAULT current_date,
  last_done_date   date,
  last_done_meter  numeric(14,2),
  next_due_date    date,
  next_due_meter   numeric(14,2),
  lead_days        integer NOT NULL DEFAULT 7 CHECK (lead_days >= 0),
  meter_lead       numeric(14,2) NOT NULL DEFAULT 0 CHECK (meter_lead >= 0),
  takes_asset_offline boolean NOT NULL DEFAULT true,
  checklist        jsonb NOT NULL DEFAULT '[]'::jsonb,
  estimated_hours  numeric(8,2),
  estimated_cost   numeric(18,2),
  assigned_to      uuid REFERENCES app_user(id),
  vendor           text,
  active           boolean NOT NULL DEFAULT true,
  created_by       uuid REFERENCES app_user(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((interval_value IS NULL) = (interval_unit IS NULL)),
  CHECK ((meter_key IS NULL) = (meter_interval IS NULL)),
  CHECK (interval_value IS NOT NULL OR meter_key IS NOT NULL)
);
CREATE INDEX maintenance_plan_asset_idx ON maintenance_plan(asset_id);

CREATE SEQUENCE work_order_no_seq;

CREATE TABLE work_order (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wo_no            text UNIQUE NOT NULL,
  asset_id         uuid NOT NULL REFERENCES asset(id),
  plan_id          uuid REFERENCES maintenance_plan(id),
  type             text NOT NULL CHECK (type IN ('preventive','corrective','breakdown','inspection','calibration')),
  title            text NOT NULL,
  description      text,
  priority         text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  -- requested: raised by a user, waiting for a maintenance manager to accept it.
  status           text NOT NULL DEFAULT 'open'
                   CHECK (status IN ('requested','open','in_progress','on_hold','completed','closed','cancelled')),
  takes_asset_offline boolean NOT NULL DEFAULT true,
  -- the asset status before work started, restored on completion
  asset_status_before text,
  requested_by     uuid REFERENCES app_user(id),
  assigned_to      uuid REFERENCES app_user(id),
  vendor           text,
  due_date         date,
  due_meter        numeric(14,2),
  started_at       timestamptz,
  completed_at     timestamptz,
  closed_at        timestamptz,
  checklist        jsonb NOT NULL DEFAULT '[]'::jsonb,
  failure_cause    text,
  resolution       text,
  meter_key        text,
  meter_reading    numeric(14,2),
  downtime_hours   numeric(10,2),
  external_cost    numeric(18,2) NOT NULL DEFAULT 0,
  created_by       uuid REFERENCES app_user(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX work_order_asset_idx ON work_order(asset_id, created_at DESC);
CREATE INDEX work_order_status_idx ON work_order(status);
CREATE INDEX work_order_assigned_idx ON work_order(assigned_to);
-- A plan has at most one unfinished work order, so generation can run any number of times.
CREATE UNIQUE INDEX work_order_one_open_per_plan ON work_order(plan_id)
  WHERE plan_id IS NOT NULL AND status NOT IN ('completed','closed','cancelled');

CREATE TABLE work_order_labour (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL REFERENCES work_order(id),
  user_id       uuid REFERENCES app_user(id),
  worker_name   text,
  work_date     date NOT NULL DEFAULT current_date,
  hours         numeric(8,2) NOT NULL CHECK (hours > 0),
  rate          numeric(12,2) NOT NULL DEFAULT 0 CHECK (rate >= 0),
  notes         text,
  created_by    uuid REFERENCES app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX work_order_labour_wo_idx ON work_order_labour(work_order_id);

CREATE TABLE work_order_part (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL REFERENCES work_order(id),
  part_no       text,
  description   text NOT NULL,
  quantity      numeric(12,3) NOT NULL CHECK (quantity > 0),
  unit          text,
  unit_cost     numeric(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  created_by    uuid REFERENCES app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX work_order_part_wo_idx ON work_order_part(work_order_id);

-- Append-only history of a work order, including comments.
CREATE TABLE work_order_event (
  id            bigserial PRIMARY KEY,
  work_order_id uuid NOT NULL REFERENCES work_order(id),
  event_type    text NOT NULL,
  actor_id      uuid REFERENCES app_user(id),
  at            timestamptz NOT NULL DEFAULT now(),
  data          jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX work_order_event_wo_idx ON work_order_event(work_order_id, at DESC);
