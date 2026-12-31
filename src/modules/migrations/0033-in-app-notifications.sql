ALTER TABLE pact.notifications ADD COLUMN category text NOT NULL DEFAULT 'updates'
    CHECK (category IN ('assigned','mentioned','comments','updates','decisions','digest'));
ALTER TABLE pact.notifications ADD COLUMN archived_at timestamptz;

-- Preserve every notification, receipt, email choice and read timestamp during the upgrade.
UPDATE pact.notifications n SET category=CASE
    WHEN n.data->>'operation'='daily-digest' THEN 'digest'
    WHEN n.data->>'reason'='mentioned' THEN 'mentioned'
    WHEN n.data->>'operation' LIKE 'decision.%' THEN 'decisions'
    WHEN n.data->>'operation' IN ('tasks.create','tasks.update') AND n.data->>'reason'='assigned'
        AND EXISTS (SELECT 1 FROM pact.events e WHERE e.id=n.event_id
            AND e.data->'after'->>'assigneeId' IS DISTINCT FROM e.data->'before'->>'assigneeId'
            AND e.data->'after'->>'assigneeId'=CASE WHEN n.user_id LIKE 'agent:%' THEN substring(n.user_id FROM 7) ELSE n.user_id END)
        THEN 'assigned'
    WHEN n.data->>'operation'='tasks.comment'
        AND EXISTS (SELECT 1 FROM pact.events e WHERE e.id=n.event_id AND (e.data->'before' IS NULL OR e.data->'before'='null'::jsonb))
        THEN 'comments'
    ELSE 'updates' END;

CREATE TABLE pact.in_app_preferences (
    user_id text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true, popups boolean NOT NULL DEFAULT true,
    assigned boolean NOT NULL DEFAULT true, mentioned boolean NOT NULL DEFAULT true,
    comments boolean NOT NULL DEFAULT true, updates boolean NOT NULL DEFAULT true,
    decisions boolean NOT NULL DEFAULT true, digest boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 1 CHECK (version>0), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pact_notifications_active ON pact.notifications(user_id,created_at DESC,id DESC) WHERE archived_at IS NULL;
CREATE INDEX pact_notifications_history ON pact.notifications(user_id,created_at DESC,id DESC);
