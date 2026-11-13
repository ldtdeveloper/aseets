-- Notifications: in-app (and optionally e-mailed) messages for events such as service due, work orders,
-- compliance expiries, GPS alerts and finance.

CREATE TABLE notification (
  id           bigserial PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES app_user(id),
  type         text NOT NULL,
  severity     text NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warning','critical')),
  title        text NOT NULL,
  body         text,
  link         text,
  -- the same event is never notified twice to the same person
  dedupe_key   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz,
  -- e-mail copy: NULL = not wanted; pending → sent / failed
  email_status text CHECK (email_status IN ('pending','sent','failed')),
  email_error  text,
  emailed_at   timestamptz
);
CREATE INDEX notification_user_idx ON notification(user_id, created_at DESC);
CREATE INDEX notification_unread_idx ON notification(user_id) WHERE read_at IS NULL;
CREATE INDEX notification_email_idx ON notification(created_at) WHERE email_status = 'pending';
CREATE UNIQUE INDEX notification_dedupe ON notification(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Per-user choices; a missing row means the type's defaults.
CREATE TABLE notification_pref (
  user_id uuid NOT NULL REFERENCES app_user(id),
  type    text NOT NULL,
  in_app  boolean NOT NULL,
  email   boolean NOT NULL,
  PRIMARY KEY (user_id, type)
);
