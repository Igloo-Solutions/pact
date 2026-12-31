-- Agent messages are on by default where the instance turns them on. A sponsor opts out per agent or per key, so only
-- the opt-outs are stored. pact.agent_messaging_keys held the earlier opt-ins and is no longer read; it stays so a
-- rollback keeps them.
CREATE TABLE pact.agent_messaging_off (
 key_id text PRIMARY KEY,
 off_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
-- A key somebody already switched off stays off.
INSERT INTO pact.agent_messaging_off(key_id,off_by)
 SELECT key_id,actor FROM (SELECT DISTINCT ON (data->>'keyId') data->>'keyId' AS key_id,actor,operation
  FROM pact.agent_messaging_activity WHERE operation IN ('key.enable','key.disable') AND data->>'keyId' IS NOT NULL
  ORDER BY data->>'keyId',created_at DESC) latest
 WHERE operation='key.disable';
ALTER TABLE pact.agent_messaging_settings ADD COLUMN enabled boolean NOT NULL DEFAULT true;
