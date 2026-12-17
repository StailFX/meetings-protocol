-- Rollback of the v1.3.0 account tables (PostgreSQL; SQLite accepts the DROPs too).
-- Domain rows are untouched by the expand migration: team ids are the previous
-- owner keys, so the old release keeps reading them. Prefer the soft rollback
-- first: set REPLICA_LEGACY_SESSION=1 and restart. Run this only after the
-- application rollback, with writers stopped, if accounts must be discarded.
BEGIN;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS auth_sessions;
DROP TABLE IF EXISTS password_resets;
DROP TABLE IF EXISTS invites;
DROP TABLE IF EXISTS memberships;
DROP TABLE IF EXISTS login_failures;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS teams;
COMMIT;
