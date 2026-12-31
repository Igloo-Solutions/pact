-- Whoever raises a change can name the people who ought to decide it. It is a suggestion only:
-- an administrator still sets the required approvers when triaging the case.
ALTER TABLE pact.proposals ADD COLUMN IF NOT EXISTS suggested_approvers jsonb NOT NULL DEFAULT '[]';
