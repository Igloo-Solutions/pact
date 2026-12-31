ALTER TABLE pact.notifications DROP CONSTRAINT notifications_category_check;
ALTER TABLE pact.notifications ADD CONSTRAINT notifications_category_check
    CHECK (category IN ('assigned','mentioned','comments','updates','decisions','digest','releases'));
ALTER TABLE pact.in_app_preferences ADD COLUMN releases boolean NOT NULL DEFAULT true;
CREATE TABLE pact.releases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), version text NOT NULL UNIQUE
        CHECK (version ~ '^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$'),
    title text NOT NULL, changes jsonb NOT NULL CHECK (jsonb_typeof(changes)='array'),
    content_hash text NOT NULL, observed_at timestamptz NOT NULL DEFAULT now()
);
