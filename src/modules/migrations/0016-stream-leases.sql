CREATE TABLE pact.stream_leases (
    id uuid PRIMARY KEY,
    actor text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX stream_leases_expiry ON pact.stream_leases(expires_at);
CREATE INDEX stream_leases_actor ON pact.stream_leases(actor);
