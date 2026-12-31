-- A repository belongs to the project, not to one board. Code is referenced from wherever the work is,
-- so a task on any board links a pull request to the same connection, and a repository is connected once.
--
-- `pact.repository_boards` recorded which boards a repository had been shared with. Nothing reads or
-- writes it now. It is kept rather than dropped because it is the only record of who shared what with
-- which board and when, and dropping it would destroy that for no gain; a later decision can remove it.
--
-- `enabled` used to mean "shared with at least one board", maintained by the connect and disconnect
-- paths. It now means "connected to this project", which is the same thing for every row that exists:
-- a repository was enabled exactly while it had a board sharing it. Rows that were disconnected stay
-- disconnected, because disconnecting was a deliberate act and this does not undo it.

COMMENT ON TABLE pact.repository_boards IS
    'Historical. Repositories are project-wide since 2026-09-20; no code reads or writes this table.';
COMMENT ON COLUMN pact.repositories.enabled IS
    'Connected to this project. A disconnected repository keeps its rows and its pull request history.';
