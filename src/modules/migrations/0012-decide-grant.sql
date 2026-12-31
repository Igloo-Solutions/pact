-- Naming the deciders on a change used to require a browser session, so no key carries the grant that now permits it.
-- Every live key receives wiki:decide, which is the state an administrator would otherwise have to set by hand on each
-- one. The grant decides nothing by itself: authorize still requires the sponsoring member to hold the administrator
-- role, so a key sponsored by anyone else gains nothing, and approvals remain with named humans in a browser.
-- This touches the Payload-owned api_keys tables rather than the pact schema because the enum value it inserts is
-- added by the preceding Payload migration, and Postgres refuses to use an enum value in the transaction that adds it.
-- "npm run migrate" runs that migration to completion first, so by here the value is committed.
INSERT INTO api_keys_scopes ("order", parent_id, value)
SELECT COALESCE((SELECT MAX(s."order") FROM api_keys_scopes s WHERE s.parent_id = k.id), 0) + 1, k.id, 'wiki:decide'
FROM api_keys k
WHERE k.revoked_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM api_keys_scopes s WHERE s.parent_id = k.id AND s.value = 'wiki:decide');
