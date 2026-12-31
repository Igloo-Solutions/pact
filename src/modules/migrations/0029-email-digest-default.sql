-- Email starts with the daily summary only; people turn on the rest themselves. Matches
-- DEFAULT_EMAIL_PREFERENCES. Rows people already saved keep their choices.
ALTER TABLE pact.email_preferences ALTER COLUMN assigned SET DEFAULT false;
ALTER TABLE pact.email_preferences ALTER COLUMN mentioned SET DEFAULT false;
ALTER TABLE pact.email_preferences ALTER COLUMN comments SET DEFAULT false;
ALTER TABLE pact.email_preferences ALTER COLUMN decisions SET DEFAULT false;
