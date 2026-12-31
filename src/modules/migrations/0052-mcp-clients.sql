ALTER TABLE public.mcp_usage_events
    ADD COLUMN client_name varchar(100),
    ADD COLUMN client_version varchar(100),
    ADD COLUMN requested_protocol varchar(100),
    ADD COLUMN capabilities text[],
    ADD COLUMN user_agent varchar(200),
    ADD COLUMN protocol_version varchar(100);
