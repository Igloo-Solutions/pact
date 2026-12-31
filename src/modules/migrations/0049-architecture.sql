-- The one document that holds this project's architecture map. Null until someone chooses one; the map itself is
-- ordinary reviewed wording in that document, so nothing about any project is written here.
ALTER TABLE pact.instance_settings ADD COLUMN IF NOT EXISTS architecture_record_id uuid REFERENCES pact.records(id);
