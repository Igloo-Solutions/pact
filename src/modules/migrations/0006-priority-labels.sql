UPDATE pact.boards SET definition = jsonb_set(definition, '{priorities}', (
 SELECT jsonb_agg(CASE WHEN p->>'id' = 'normal' AND p->>'label' = 'Normal' THEN p || '{"label":"Medium"}'::jsonb ELSE p END)
 FROM jsonb_array_elements(definition->'priorities') p
)) WHERE definition->'priorities' @> '[{"id":"normal","label":"Normal"}]'::jsonb;
