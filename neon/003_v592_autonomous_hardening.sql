-- NEXO Trade AI V5.9.2 — Autonomous BOT Hardening (Additive, idempotent migration).
-- Prerequisites: Apply neon/001_paper_journal.sql and neon/002_v590_cloud_sync_auth_bot.sql first.
-- Non-destructive: only adds columns/indexes needed for distributed execution locking,
-- fencing tokens, client/server heartbeat separation, and tick deduplication.
-- Never store exchange credentials, live API keys, or plaintext tokens in these tables.

BEGIN;

CREATE SCHEMA IF NOT EXISTS nexo;

ALTER TABLE nexo.bot_lock
  ADD COLUMN IF NOT EXISTS exec_id text,
  ADD COLUMN IF NOT EXISTS exec_lease_until bigint,
  ADD COLUMN IF NOT EXISTS fencing_token bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_client_heartbeat_at bigint,
  ADD COLUMN IF NOT EXISTS last_server_heartbeat_at bigint,
  ADD COLUMN IF NOT EXISTS processed_exec_ids jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Ensure existing rows have a valid non-negative fencing token and JSON array.
UPDATE nexo.bot_lock
SET fencing_token = GREATEST(COALESCE(fencing_token, 0), 0),
    processed_exec_ids = CASE
      WHEN jsonb_typeof(processed_exec_ids) = 'array' THEN processed_exec_ids
      ELSE '[]'::jsonb
    END
WHERE lock_id = 'nexo-primary-bot';

-- Guard constraint on processed_exec_ids shape (idempotent).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_nexo_bot_lock_processed_exec_ids'
  ) THEN
    ALTER TABLE nexo.bot_lock
      ADD CONSTRAINT chk_nexo_bot_lock_processed_exec_ids
      CHECK (jsonb_typeof(processed_exec_ids) = 'array');
  END IF;
END $$;

COMMIT;
