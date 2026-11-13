-- Phase 1: core asset register
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE department (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text UNIQUE NOT NULL,
  name        text NOT NULL,
  cost_center text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_user (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text UNIQUE NOT NULL,
  name          text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN (
                  'admin','asset_manager','finance','maintenance_manager','technician',
                  'approver','fleet_manager','it_admin','employee','auditor')),
  department_id uuid REFERENCES department(id),
  employee_code text UNIQUE,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Site > building > floor > room; yards and land parcels too.
CREATE TABLE location (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id  uuid REFERENCES location(id),
  type       text NOT NULL CHECK (type IN ('site','building','floor','room','yard','warehouse','other')),
  code       text UNIQUE NOT NULL,
  name       text NOT NULL,
  address    text,
  latitude   numeric(9,6),
  longitude  numeric(9,6),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE asset_category (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id           uuid REFERENCES asset_category(id),
  code                text UNIQUE NOT NULL,
  name                text NOT NULL,
  description         text,
  number_prefix       text NOT NULL,
  next_number         integer NOT NULL DEFAULT 1,
  depreciation_method text NOT NULL DEFAULT 'straight_line'
                      CHECK (depreciation_method IN ('straight_line','wdv','units_of_production','none')),
  useful_life_months  integer,
  salvage_percent     numeric(5,2) NOT NULL DEFAULT 5,
  tracking_mode       text NOT NULL DEFAULT 'none'
                      CHECK (tracking_mode IN ('none','gps','meter','it','license','property')),
  active              boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now()
);

-- Versioned field definitions per category. `fields` is an array of field specs
-- (key, label, type, required, unit, options, min, max, expiry, searchable, help).
CREATE TABLE attribute_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES asset_category(id),
  version     integer NOT NULL,
  fields      jsonb NOT NULL,
  created_by  uuid REFERENCES app_user(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category_id, version)
);

CREATE TABLE asset (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       text NOT NULL DEFAULT 'default',
  asset_no         text UNIQUE NOT NULL,
  name             text NOT NULL,
  category_id      uuid NOT NULL REFERENCES asset_category(id),
  template_version integer NOT NULL,
  status           text NOT NULL DEFAULT 'available'
                   CHECK (status IN ('available','in_use','under_maintenance','in_transit','lost','disposed')),
  qr_code          text UNIQUE NOT NULL,
  rfid_epc         text UNIQUE,
  location_id      uuid REFERENCES location(id),
  department_id    uuid REFERENCES department(id),
  custodian_id     uuid REFERENCES app_user(id),
  parent_asset_id  uuid REFERENCES asset(id),
  acquisition_date date,
  capitalization_date date,
  cost             numeric(18,2),
  currency         text NOT NULL DEFAULT 'INR',
  vendor           text,
  po_number        text,
  invoice_number   text,
  warranty_expiry  date,
  attributes       jsonb NOT NULL DEFAULT '{}'::jsonb,
  disposed_at      date,
  disposal_method  text,
  disposal_value   numeric(18,2),
  created_by       uuid REFERENCES app_user(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asset_category_idx ON asset(category_id);
CREATE INDEX asset_status_idx ON asset(status);
CREATE INDEX asset_location_idx ON asset(location_id);
CREATE INDEX asset_custodian_idx ON asset(custodian_id);
CREATE INDEX asset_attributes_gin ON asset USING gin (attributes jsonb_path_ops);

CREATE TABLE assignment (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id               uuid NOT NULL REFERENCES asset(id),
  assignee_user_id       uuid REFERENCES app_user(id),
  assignee_department_id uuid REFERENCES department(id),
  location_id            uuid REFERENCES location(id),
  assigned_by            uuid REFERENCES app_user(id),
  assigned_at            timestamptz NOT NULL DEFAULT now(),
  expected_return        date,
  returned_at            timestamptz,
  condition_out          text,
  condition_in           text,
  notes                  text
);
CREATE INDEX assignment_asset_idx ON assignment(asset_id);

-- Append-only history: every lifecycle action writes one row.
CREATE TABLE asset_event (
  id         bigserial PRIMARY KEY,
  asset_id   uuid NOT NULL REFERENCES asset(id),
  event_type text NOT NULL,
  actor_id   uuid REFERENCES app_user(id),
  at         timestamptz NOT NULL DEFAULT now(),
  data       jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX asset_event_asset_idx ON asset_event(asset_id, at DESC);

CREATE TABLE document (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id    uuid NOT NULL REFERENCES asset(id),
  doc_type    text NOT NULL,
  file_name   text NOT NULL,
  stored_name text NOT NULL,
  mime_type   text,
  size_bytes  integer,
  expiry_date date,
  uploaded_by uuid REFERENCES app_user(id),
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX document_asset_idx ON document(asset_id);
