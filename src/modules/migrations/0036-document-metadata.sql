-- Display metadata has its own concurrency token, independent of reviewed wording.
ALTER TABLE pact.records ADD COLUMN metadata_version integer NOT NULL DEFAULT 1 CHECK (metadata_version > 0);

-- Older category/archive writers also advance the token during a rolling upgrade.
CREATE FUNCTION pact.record_metadata_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW.title, NEW.category, NEW.archived_at, NEW.archived_reason, NEW.merged_into)
        IS DISTINCT FROM ROW(OLD.title, OLD.category, OLD.archived_at, OLD.archived_reason, OLD.merged_into) THEN
        NEW.metadata_version := OLD.metadata_version + 1;
    ELSE
        NEW.metadata_version := OLD.metadata_version;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER record_metadata_version BEFORE UPDATE ON pact.records
    FOR EACH ROW EXECUTE FUNCTION pact.record_metadata_version();
