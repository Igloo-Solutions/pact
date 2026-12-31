-- Email notifications. Each person chooses which notifications also reach them by email; the
-- in-app inbox is unchanged. A missing row means the defaults below.
CREATE TABLE IF NOT EXISTS pact.email_preferences (
 user_id text PRIMARY KEY,
 enabled boolean NOT NULL DEFAULT true,
 assigned boolean NOT NULL DEFAULT true,
 mentioned boolean NOT NULL DEFAULT true,
 comments boolean NOT NULL DEFAULT true,
 updates boolean NOT NULL DEFAULT false,
 decisions boolean NOT NULL DEFAULT true,
 digest boolean NOT NULL DEFAULT true,
 version integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now()
);

-- One email per notification at most. Claimed, sent outside the claim and fenced by attempts, the
-- same way agent webhooks are.
CREATE TABLE IF NOT EXISTS pact.email_deliveries (
 id uuid PRIMARY KEY,
 notification_id uuid NOT NULL UNIQUE REFERENCES pact.notifications(id),
 user_id text NOT NULL,
 category text NOT NULL,
 state text NOT NULL DEFAULT 'pending',
 attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(),
 last_error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS email_deliveries_due ON pact.email_deliveries(state, available_at);

-- Notifications start fresh. Until now no instance ran the worker, so every event since it opened
-- was still queued. Turning them all into notifications at once would bury people in stale items;
-- the changes themselves stay in each task's activity and the Activity page.
UPDATE pact.outbox SET state='skipped', last_error='Queued before notification delivery started; history stays in activity' WHERE state='pending';
