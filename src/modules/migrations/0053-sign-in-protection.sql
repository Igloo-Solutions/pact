-- Sign-in, password and recovery attempts, counted per browser, address or account for a few minutes at a time.
-- Buckets and subjects are keyed hashes, so no email or network address is stored here.
CREATE TABLE pact.attempts (
    bucket text PRIMARY KEY,
    subject text,
    count integer NOT NULL,
    ends_at timestamptz NOT NULL
);
CREATE INDEX attempts_subject ON pact.attempts(subject) WHERE subject IS NOT NULL;
CREATE INDEX attempts_expiry ON pact.attempts(ends_at);
-- Recovery tokens are stored as a hash from this release on. A readable one still waiting would not match, so
-- it goes now rather than staying in the table and its backups.
UPDATE public.users SET reset_password_token=NULL,reset_password_expiration=NULL WHERE reset_password_token IS NOT NULL;
