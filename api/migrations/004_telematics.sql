-- Phase 4: GPS / telematics, live map, geofences, alerts, automatic meters

-- Who may send positions in: a GPS provider's server, a gateway, or the built-in simulator. The API key is
-- shown once when created; only its hash is kept.
CREATE TABLE telematics_source (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  kind       text NOT NULL DEFAULT 'generic' CHECK (kind IN ('generic','simulator')),
  key_hash   text UNIQUE,
  key_prefix text,
  active     boolean NOT NULL DEFAULT true,
  last_used_at timestamptz,
  created_by uuid REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A tracker, identified by the provider's device ID (usually the IMEI), linked to at most one asset.
CREATE TABLE gps_device (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_uid   text UNIQUE NOT NULL,
  source_id    uuid REFERENCES telematics_source(id),
  asset_id     uuid UNIQUE REFERENCES asset(id),
  name         text,
  active       boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gps_position (
  id           bigserial PRIMARY KEY,
  device_id    uuid NOT NULL REFERENCES gps_device(id),
  asset_id     uuid REFERENCES asset(id),
  ts           timestamptz NOT NULL,
  lat          numeric(9,6) NOT NULL,
  lng          numeric(9,6) NOT NULL,
  speed_kmh    numeric(6,1) NOT NULL DEFAULT 0,
  heading      smallint,
  ignition     boolean,
  odometer_km  numeric(12,1),
  engine_hours numeric(10,2),
  received_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, ts)
);
CREATE INDEX gps_position_asset_ts_idx ON gps_position(asset_id, ts DESC);

-- Latest known state per tracked asset; also remembers what has already been alerted.
CREATE TABLE asset_telemetry (
  asset_id        uuid PRIMARY KEY REFERENCES asset(id),
  device_id       uuid REFERENCES gps_device(id),
  ts              timestamptz NOT NULL,
  lat             numeric(9,6) NOT NULL,
  lng             numeric(9,6) NOT NULL,
  speed_kmh       numeric(6,1) NOT NULL DEFAULT 0,
  heading         smallint,
  ignition        boolean,
  status          text NOT NULL CHECK (status IN ('moving','idle','stopped','offline')),
  odometer_km     numeric(12,1),
  engine_hours    numeric(10,2),
  idle_since      timestamptz,
  idle_alerted    boolean NOT NULL DEFAULT false,
  overspeeding    boolean NOT NULL DEFAULT false,
  inside          uuid[] NOT NULL DEFAULT '{}',
  out_of_hours_alerted_on date,
  offline_alerted boolean NOT NULL DEFAULT false,
  meters_synced_at timestamptz
);

-- A polygon or circle on the map. With no assets linked it applies to every tracked asset.
CREATE TABLE geofence (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  shape          text NOT NULL CHECK (shape IN ('polygon','circle')),
  polygon        jsonb,                      -- [[lat, lng], ...]
  center_lat     numeric(9,6),
  center_lng     numeric(9,6),
  radius_m       integer CHECK (radius_m > 0),
  location_id    uuid REFERENCES location(id),
  alert_on_enter boolean NOT NULL DEFAULT false,
  alert_on_exit  boolean NOT NULL DEFAULT true,
  color          text NOT NULL DEFAULT '#2a78d6',
  active         boolean NOT NULL DEFAULT true,
  created_by     uuid REFERENCES app_user(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((shape = 'polygon' AND jsonb_array_length(polygon) >= 3) OR (shape = 'circle' AND center_lat IS NOT NULL AND radius_m IS NOT NULL))
);
CREATE TABLE geofence_asset (
  geofence_id uuid NOT NULL REFERENCES geofence(id) ON DELETE CASCADE,
  asset_id    uuid NOT NULL REFERENCES asset(id),
  PRIMARY KEY (geofence_id, asset_id)
);

CREATE TABLE telematics_alert (
  id              bigserial PRIMARY KEY,
  asset_id        uuid REFERENCES asset(id),
  device_id       uuid REFERENCES gps_device(id),
  type            text NOT NULL CHECK (type IN ('overspeed','idling','geofence_enter','geofence_exit','out_of_hours','offline','tamper')),
  severity        text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','critical')),
  message         text NOT NULL,
  ts              timestamptz NOT NULL,
  lat             numeric(9,6),
  lng             numeric(9,6),
  data            jsonb NOT NULL DEFAULT '{}'::jsonb,
  acknowledged_by uuid REFERENCES app_user(id),
  acknowledged_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX telematics_alert_open_idx ON telematics_alert(created_at DESC) WHERE acknowledged_at IS NULL;
CREATE INDEX telematics_alert_asset_idx ON telematics_alert(asset_id, ts DESC);
