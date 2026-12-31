ALTER TABLE pact.development_links ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX pact_development_link_id ON pact.development_links(id);
CREATE INDEX pact_repository_delivery_age ON pact.repository_deliveries(received_at);
