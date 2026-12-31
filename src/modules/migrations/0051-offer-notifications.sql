-- Offers get their own setting. Each saved choice starts where that person's "assigned" choice already is, so nobody
-- silently loses offer notices and nobody starts getting email they never asked for. New accounts follow each channel's
-- defaults: in-app categories start on, email starts with the daily summary only.
ALTER TABLE pact.email_preferences ADD COLUMN offered boolean NOT NULL DEFAULT false;
UPDATE pact.email_preferences SET offered=assigned;
ALTER TABLE pact.in_app_preferences ADD COLUMN offered boolean NOT NULL DEFAULT true;
UPDATE pact.in_app_preferences SET offered=assigned;
ALTER TABLE pact.notifications DROP CONSTRAINT notifications_category_check;
ALTER TABLE pact.notifications ADD CONSTRAINT notifications_category_check
    CHECK (category IN ('assigned','offered','mentioned','comments','updates','decisions','digest','releases','intake'));
UPDATE pact.notifications SET category='offered' WHERE category='assigned' AND data->>'reason'='offered';
