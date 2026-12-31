-- Sources are frozen originals. A source has exactly one version: the text as first captured.
-- Everything that changes over time is a document (pact.records) with reviewed versions.
-- Sources captured before this release with more than one revision are promoted into documents:
-- revision 1 stays the source; every revision becomes a document version; later source rows are retired.
ALTER TABLE pact.sources ADD COLUMN IF NOT EXISTS retired boolean NOT NULL DEFAULT false;
ALTER TABLE pact.records ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE pact.proposals ADD COLUMN IF NOT EXISTS provenance jsonb;
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='pact.record_revisions'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%classification%' LOOP
  EXECUTE format('ALTER TABLE pact.record_revisions DROP CONSTRAINT %I',c.conname);
 END LOOP;
 ALTER TABLE pact.record_revisions ADD CONSTRAINT pact_record_revisions_classification CHECK(classification IN ('approved','legacy','promoted'));
END $$;
CREATE INDEX IF NOT EXISTS pact_sources_current ON pact.sources(created_at DESC) WHERE revision=1;
CREATE INDEX IF NOT EXISTS pact_records_category ON pact.records(category);

-- A best-effort reading category from a title and provenance. Editors can change it at any time; it approves nothing.
CREATE OR REPLACE FUNCTION pact.default_category(title text, provenance jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE
  WHEN title ~* '(terms of service|privacy|legal|trademark|agreement|contract|tos\M)' THEN 'Legal and policy'
  WHEN title ~* '(brand|design system|logo|marketing|pitch|landing|photos|mockup|design rationale)' THEN 'Brand and marketing'
  WHEN title ~* '(fsd|register|exchange states|edge case|fee|plg|milestones|founding|spec|knowledge pack|faq|zip)' THEN 'Product specification'
  WHEN provenance->'legacy'->>'collection'='records' OR title ~* '(review call|workshop|call —|call -|1-on-1)' THEN 'Meetings and calls'
  WHEN provenance->'legacy'->>'collection'='wiki_pages' THEN 'Wiki pages'
  WHEN title ~* '(sop|standard|lifecycle|intake|instructions|how to|updating the wiki|handing a document)' THEN 'Standards and process'
  WHEN provenance->>'type' IN ('conversation','progress','manual','monday','implementation-evidence','implementation-review','code-review','analysis','decision-record','agent_capture','poc','spec','document') THEN 'Working notes and evidence'
  ELSE 'General'
 END
$$;

DO $$
DECLARE s record; v record; rec_id uuid; rec_rev integer; base_slug text; new_slug text; n integer; original record;
BEGIN
 FOR s IN SELECT id, max(revision) AS latest FROM pact.sources GROUP BY id HAVING count(*)>1 ORDER BY min(created_at), id LOOP
  SELECT * INTO original FROM pact.sources WHERE id=s.id AND revision=1;
  -- A document already carrying this source, through an applied version or a proposal.
  SELECT rr.record_id INTO rec_id FROM pact.record_revisions rr WHERE rr.sources @> jsonb_build_array(jsonb_build_object('sourceId',s.id::text)) ORDER BY rr.revision LIMIT 1;
  IF rec_id IS NULL THEN
   SELECT p.record_id INTO rec_id FROM pact.proposals p WHERE p.sources @> jsonb_build_array(jsonb_build_object('sourceId',s.id::text)) ORDER BY p.created_at LIMIT 1;
  END IF;
  IF rec_id IS NULL THEN
   base_slug := left(trim(both '-' from regexp_replace(lower(original.title),'[^a-z0-9]+','-','g')),180);
   IF base_slug='' THEN base_slug := 'document'; END IF;
   new_slug := base_slug; n := 1;
   WHILE EXISTS(SELECT 1 FROM pact.records WHERE slug=new_slug) LOOP n := n+1; new_slug := base_slug||'-'||n; END LOOP;
   rec_id := gen_random_uuid();
   INSERT INTO pact.records(id,slug,title,revision,category) VALUES(rec_id,new_slug,original.title,0,pact.default_category(original.title,original.provenance));
  END IF;
  SELECT revision INTO rec_rev FROM pact.records WHERE id=rec_id;
  IF rec_rev=0 THEN
   FOR v IN SELECT * FROM pact.sources WHERE id=s.id ORDER BY revision LOOP
    INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification,receipt_id,created_at)
    VALUES(rec_id,v.revision,v.body,jsonb_build_array(jsonb_build_object('sourceId',s.id::text,'revision',v.revision)),'promoted',NULL,v.created_at);
   END LOOP;
   UPDATE pact.records SET revision=s.latest, title=(SELECT title FROM pact.sources WHERE id=s.id AND revision=s.latest) WHERE id=rec_id;
  END IF;
  UPDATE pact.records SET category=pact.default_category(original.title,original.provenance) WHERE id=rec_id AND category IS NULL;
  UPDATE pact.sources SET retired=true WHERE id=s.id AND revision>1;
 END LOOP;
 -- Documents that never had a multi-revision source still get a reading category.
 UPDATE pact.records r SET category=pact.default_category(r.title,COALESCE((SELECT src.provenance FROM pact.record_revisions rr JOIN pact.sources src ON src.id=(rr.sources->0->>'sourceId')::uuid AND src.revision=1 WHERE rr.record_id=r.id ORDER BY rr.revision LIMIT 1),'{}'::jsonb)) WHERE r.category IS NULL;
END $$;
