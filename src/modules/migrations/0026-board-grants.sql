-- A key's board list was fixed when it was issued, so a board created later was invisible to every existing key
-- and the only remedy was a new key. Keys may now be granted every board, which follows boards created later.
--
-- A live key that was given every board that existed when it was issued becomes such a key: that is what its
-- sponsor chose, and the boards it lacks are only the ones created since. A key whose sponsor left an existing
-- board off keeps its list exactly, and a key with no boards stays without board access.
UPDATE api_keys k SET all_boards = true, updated_at = now()
WHERE k.revoked_at IS NULL AND NOT k.all_boards
  AND jsonb_array_length(COALESCE(k.board_ids, '[]'::jsonb)) > 0
  AND NOT EXISTS (
      SELECT 1 FROM pact.boards b
      WHERE NOT (COALESCE(k.board_ids, '[]'::jsonb) ? b.id::text)
        AND NOT EXISTS (SELECT 1 FROM pact.events e
            WHERE e.board_id = b.id AND e.operation = 'boards.create' AND e.created_at > k.created_at));

-- Creating and configuring boards needed a browser session, so no key carries the grant that now permits it.
-- Live keys that can already change tasks and are sponsored by an administrator receive it. The grant does
-- nothing by itself: authorize still requires the sponsor to hold the administrator role.
INSERT INTO api_keys_scopes ("order", parent_id, value)
SELECT COALESCE((SELECT MAX(s."order") FROM api_keys_scopes s WHERE s.parent_id = k.id), 0) + 1, k.id, 'boards:manage'
FROM api_keys k JOIN users u ON u.id = k.created_by_id
WHERE k.revoked_at IS NULL AND u.role = 'admin'
  AND EXISTS (SELECT 1 FROM api_keys_scopes s WHERE s.parent_id = k.id AND s.value = 'tasks:write')
  AND NOT EXISTS (SELECT 1 FROM api_keys_scopes s WHERE s.parent_id = k.id AND s.value = 'boards:manage');
