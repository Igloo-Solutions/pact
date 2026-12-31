-- Everyone has a handle, so everyone can be @mentioned. Members who had none get one by the rule
-- chooseHandle in src/modules/handles.ts uses for new members: the first name, then the start of the
-- email address, then the whole name, then the first of those with -2, -3 … added, skipping any
-- handle a member or agent already holds. Existing handles are never changed.
DO $$
DECLARE
    person record;
    candidate text;
    base text;
    chosen text;
    n integer;
BEGIN
    FOR person IN SELECT id, email, display_name FROM public.users WHERE handle IS NULL OR handle = '' ORDER BY id LOOP
        chosen := NULL;
        base := NULL;
        FOREACH candidate IN ARRAY ARRAY[
            split_part(btrim(coalesce(person.display_name, '')), ' ', 1),
            regexp_replace(split_part(person.email, '@', 1), '[._+-].*$', ''),
            coalesce(person.display_name, ''),
            split_part(person.email, '@', 1)
        ] LOOP
            candidate := regexp_replace(left(btrim(regexp_replace(lower(candidate), '[^a-z0-9]+', '-', 'g'), '-'), 40), '-+$', '');
            CONTINUE WHEN candidate !~ '^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$';
            base := coalesce(base, candidate);
            IF NOT EXISTS (SELECT 1 FROM public.users WHERE handle = candidate) AND NOT EXISTS (SELECT 1 FROM pact.agents WHERE handle = candidate) THEN
                chosen := candidate;
                EXIT;
            END IF;
        END LOOP;
        IF chosen IS NULL THEN
            base := coalesce(base, 'member');
            n := 2;
            LOOP
                candidate := left(base, 40 - length(n::text) - 1) || '-' || n;
                IF NOT EXISTS (SELECT 1 FROM public.users WHERE handle = candidate) AND NOT EXISTS (SELECT 1 FROM pact.agents WHERE handle = candidate) THEN
                    chosen := candidate;
                    EXIT;
                END IF;
                n := n + 1;
            END LOOP;
        END IF;
        UPDATE public.users SET handle = chosen, updated_at = now() WHERE id = person.id;
    END LOOP;
END $$;
