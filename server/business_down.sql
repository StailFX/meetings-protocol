-- PostgreSQL only. Use before accepting writes, or after restoring a snapshot.
-- For an application rollback leave the expanded schema in place.
BEGIN;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '5s';
LOCK TABLE invites, teams, password_resets, saved_digests, ai_usage IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM password_resets) OR EXISTS (SELECT FROM saved_digests)
     OR EXISTS (SELECT FROM ai_usage) OR EXISTS (SELECT FROM teams WHERE plan <> 'team')
     OR EXISTS (SELECT FROM invites WHERE revoked_at IS NOT NULL OR id <> substr(token_hash,1,16))
  THEN RAISE EXCEPTION 'Release data present. Keep expanded schema.';
  END IF;
END $$;
DROP TABLE password_resets, saved_digests, ai_usage;
ALTER TABLE invites DROP COLUMN revoked_at, DROP COLUMN id;
ALTER TABLE teams DROP COLUMN plan;
COMMIT;
