-- PostgreSQL schema rollback after application rollback, with writers stopped.
-- Retain any saved meetings: an occupied table blocks this cleanup.
BEGIN;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '5s';
LOCK TABLE imported_revisions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM imported_revisions) THEN
        RAISE EXCEPTION 'Imported meetings exist; retain this additive table for the next release';
    END IF;
END $$;
DROP TABLE imported_revisions;
COMMIT;
