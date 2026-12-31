-- Configuring email intake and handling its queue needed a browser session, so no key carries the grant that now
-- permits it. Live keys an administrator already trusted to administer boards (boards:manage under an administrator
-- sponsor) receive it; narrower keys, such as a website form's key that only creates tasks, do not. The grant does
-- nothing by itself: authorize still requires the sponsor to hold the administrator role, and the intake code also
-- requires the key to reach every board.
-- This touches the Payload-owned api_keys tables rather than the pact schema because the enum value it inserts is
-- added by the preceding legacy migration, and Postgres refuses to use an enum value in the transaction that adds it.
-- "npm run migrate" runs that migration to completion first, so by here the value is committed.
INSERT INTO api_keys_scopes ("order", parent_id, value)
SELECT COALESCE((SELECT MAX(s."order") FROM api_keys_scopes s WHERE s.parent_id = k.id), 0) + 1, k.id, 'email:manage'
FROM api_keys k JOIN users u ON u.id = k.created_by_id
WHERE k.revoked_at IS NULL AND u.role = 'admin'
  AND EXISTS (SELECT 1 FROM api_keys_scopes s WHERE s.parent_id = k.id AND s.value = 'boards:manage')
  AND NOT EXISTS (SELECT 1 FROM api_keys_scopes s WHERE s.parent_id = k.id AND s.value = 'email:manage');
