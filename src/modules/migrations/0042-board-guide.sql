-- A board's guide is its team's working rules for anyone, person or agent, who works the board: who decides,
-- how work is recorded, which clock to read, how to send a large batch. Administrators write it in board
-- settings; boards.list returns it, so an agent with a new key reads it in the same call that gives it the board.
-- guide_updated_at lets an agent tell whether the guide changed since it last read it. Editing the guide does not
-- change schema_version, so a guide edit never makes a task write answer SCHEMA_CONFLICT.
ALTER TABLE pact.boards ADD COLUMN IF NOT EXISTS guide text NOT NULL DEFAULT '';
ALTER TABLE pact.boards ADD COLUMN IF NOT EXISTS guide_updated_at timestamptz;
