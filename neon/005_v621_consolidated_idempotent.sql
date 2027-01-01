-- NEXO Trade AI V6.2.1 — Consolidated, Transactional, Idempotent Neon Migration
-- Safe to run on an existing Neon PostgreSQL database that has applied 001, 001-002, 001-003, or none.
-- Strictly additive & non-destructive:
--   - NO DROP (not even DROP POLICY)
--   - NO TRUNCATE
--   - NO DELETE
--   - NO destructive reset or new database
--   - Preserves existing balances, positions, authentication sessions, BOT locks, and transaction history.
-- Never store exchange credentials, live API keys, or plaintext tokens in these tables.
-- Runtime role should NOT be superuser and should NOT have BYPASSRLS.
-- Always call SELECT set_config('app.user_id', verified_owner_id, true) inside each transaction
-- when accessing owner-scoped RLS tables.
-- LIVE_TRADING_ENABLED=false · PAPER_ONLY=true · BOT is NEVER auto-restarted.

BEGIN;

CREATE SCHEMA IF NOT EXISTS nexo;

-- ============================================================================
-- 1. Legacy paper journal schema (from 001_paper_journal.sql)
-- ============================================================================
CREATE TABLE IF NOT EXISTS nexo.paper_sessions (
  owner_id text NOT NULL,
  session_id text NOT NULL,
  symbol text NOT NULL,
  starting_equity numeric NOT NULL CHECK (starting_equity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, session_id)
);

CREATE TABLE IF NOT EXISTS nexo.paper_events (
  owner_id text NOT NULL,
  session_id text NOT NULL,
  event_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  kind text NOT NULL,
  source text NOT NULL,
  symbol text NOT NULL,
  side text CHECK (side IN ('LONG', 'SHORT') OR side IS NULL),
  executed_price numeric CHECK (executed_price > 0),
  quantity numeric CHECK (quantity >= 0),
  fee numeric NOT NULL DEFAULT 0 CHECK (fee >= 0),
  pnl numeric,
  PRIMARY KEY (owner_id, session_id, event_id),
  FOREIGN KEY (owner_id, session_id) REFERENCES nexo.paper_sessions(owner_id, session_id)
);

CREATE TABLE IF NOT EXISTS nexo.paper_layout (
  owner_id text PRIMARY KEY,
  layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. Authentication tables (from 002_v590_cloud_sync_auth_bot.sql)
--    NOTE: Queried pre-auth before app.user_id is set; keep RLS disabled here.
-- ============================================================================
CREATE TABLE IF NOT EXISTS nexo.auth_config (
  config_id text PRIMARY KEY CHECK (config_id = 'primary'),
  owner_id text NOT NULL,
  email text NOT NULL,
  password_hash text NOT NULL,
  salt text NOT NULL,
  claimed_at bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS nexo.auth_sessions (
  token_hash text PRIMARY KEY,
  session_id text UNIQUE NOT NULL,
  owner_id text NOT NULL,
  email text NOT NULL,
  device_label text NOT NULL,
  created_at bigint NOT NULL,
  last_verified_login_at bigint NOT NULL,
  last_seen_at bigint NOT NULL,
  revoked_at bigint
);

CREATE INDEX IF NOT EXISTS idx_nexo_auth_sessions_owner
  ON nexo.auth_sessions (owner_id, last_seen_at DESC);

-- ============================================================================
-- 3. Unified workspace & BOT state (from 002 + 003 additive hardening)
-- ============================================================================
CREATE TABLE IF NOT EXISTS nexo.paper_workspace (
  owner_id text PRIMARY KEY,
  state_json jsonb NOT NULL CHECK (jsonb_typeof(state_json) = 'object'),
  imported_event_keys jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(imported_event_keys) = 'array'),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS nexo.bot_lock (
  lock_id text PRIMARY KEY CHECK (lock_id = 'nexo-primary-bot'),
  owner_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('STOPPED', 'RUNNING', 'PAUSED', 'STALE')),
  owner_session_id text,
  owner_device text,
  lease_until bigint,
  last_heartbeat_at bigint,
  started_at bigint,
  paused_at bigint,
  stopped_at bigint,
  last_action_id text,
  last_tick_at bigint,
  tick_count bigint NOT NULL DEFAULT 0 CHECK (tick_count >= 0),
  last_error text,
  runtime_mode text NOT NULL DEFAULT 'SERVER_IN_PROCESS',
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at bigint NOT NULL,
  exec_id text,
  exec_lease_until bigint,
  fencing_token bigint NOT NULL DEFAULT 0,
  last_client_heartbeat_at bigint,
  last_server_heartbeat_at bigint,
  processed_exec_ids jsonb NOT NULL DEFAULT '[]'::jsonb
);

-- Additive columns if nexo.bot_lock already existed from 002 without 003
ALTER TABLE nexo.bot_lock
  ADD COLUMN IF NOT EXISTS exec_id text,
  ADD COLUMN IF NOT EXISTS exec_lease_until bigint,
  ADD COLUMN IF NOT EXISTS fencing_token bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_client_heartbeat_at bigint,
  ADD COLUMN IF NOT EXISTS last_server_heartbeat_at bigint,
  ADD COLUMN IF NOT EXISTS processed_exec_ids jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Safe normalization only on malformed/null hardening columns (never changes state/balances/locks)
UPDATE nexo.bot_lock
SET fencing_token = GREATEST(COALESCE(fencing_token, 0), 0),
    processed_exec_ids = CASE
      WHEN jsonb_typeof(processed_exec_ids) = 'array' THEN processed_exec_ids
      ELSE '[]'::jsonb
    END
WHERE lock_id = 'nexo-primary-bot'
  AND (fencing_token IS NULL OR fencing_token < 0 OR processed_exec_ids IS NULL OR jsonb_typeof(processed_exec_ids) <> 'array');

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'nexo'
      AND t.relname = 'bot_lock'
      AND c.conname = 'chk_nexo_bot_lock_processed_exec_ids'
  ) THEN
    ALTER TABLE nexo.bot_lock
      ADD CONSTRAINT chk_nexo_bot_lock_processed_exec_ids
      CHECK (jsonb_typeof(processed_exec_ids) = 'array');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS nexo.bot_runtime_log (
  event_id text PRIMARY KEY,
  owner_id text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  detail text NOT NULL DEFAULT '',
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'good', 'bad')),
  created_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nexo_bot_runtime_log_owner
  ON nexo.bot_runtime_log (owner_id, created_at DESC);

-- ============================================================================
-- 4. Execution Bridge tables (from 004_v601_execution_bridge.sql)
--    Fixes: relation "nexo.execution_orders" does not exist
--           relation "nexo.auth_rate_limits" does not exist
-- ============================================================================
CREATE TABLE IF NOT EXISTS nexo.execution_orders (
  client_oid text PRIMARY KEY,
  owner_id text NOT NULL,
  execution_mode text NOT NULL CHECK (execution_mode IN ('paper', 'bitget-demo')),
  source text NOT NULL CHECK (source IN ('Bot', 'Thủ công', 'Hedge')),
  action text NOT NULL CHECK (action IN ('ENTRY', 'EXIT', 'LIMIT_EXIT', 'CANCEL')),
  symbol text NOT NULL,
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  order_type text NOT NULL CHECK (order_type IN ('market', 'limit')),
  qty double precision NOT NULL CHECK (qty > 0),
  price double precision,
  reduce_only boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (
    status IN ('PENDING', 'SUBMITTED', 'OPEN', 'PARTIAL', 'FILLED', 'CANCELLED', 'REJECTED', 'UNKNOWN')
  ),
  exchange_order_id text,
  filled_qty double precision NOT NULL DEFAULT 0 CHECK (filled_qty >= 0),
  avg_price double precision,
  fee double precision NOT NULL DEFAULT 0,
  response_json jsonb,
  error_code text,
  error_message text,
  recovery_attempts integer NOT NULL DEFAULT 0 CHECK (recovery_attempts >= 0),
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nexo_exec_orders_owner_status
  ON nexo.execution_orders (owner_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_nexo_exec_orders_owner_symbol
  ON nexo.execution_orders (owner_id, symbol, created_at DESC);

-- NOTE: Queried pre-auth during login/setup rate limiting; keep RLS disabled here.
CREATE TABLE IF NOT EXISTS nexo.auth_rate_limits (
  bucket_key text PRIMARY KEY,
  hits_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(hits_json) = 'array'),
  window_ms bigint NOT NULL CHECK (window_ms >= 1000),
  max_hits integer NOT NULL CHECK (max_hits >= 1),
  updated_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nexo_auth_rate_limits_updated
  ON nexo.auth_rate_limits (updated_at);

-- ============================================================================
-- 5. Row-Level Security (idempotent, zero DROP POLICY)
-- ============================================================================
ALTER TABLE nexo.paper_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.paper_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.paper_layout ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.paper_workspace ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.bot_lock ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.bot_runtime_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.execution_orders ENABLE ROW LEVEL SECURITY;

ALTER TABLE nexo.paper_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.paper_events FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.paper_layout FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.paper_workspace FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.bot_lock FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.bot_runtime_log FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.execution_orders FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'nexo' AND tablename = 'paper_sessions' AND policyname = 'session_owner'
  ) THEN
    CREATE POLICY session_owner ON nexo.paper_sessions
      USING (owner_id = nullif(current_setting('app.user_id', true), ''))
      WITH CHECK (owner_id = nullif(current_setting('app.user_id', true), ''));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'nexo' AND tablename = 'paper_events' AND policyname = 'event_owner'
  ) THEN
    CREATE POLICY event_owner ON nexo.paper_events
      USING (owner_id = nullif(current_setting('app.user_id', true), ''))
      WITH CHECK (owner_id = nullif(current_setting('app.user_id', true), ''));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'nexo' AND tablename = 'paper_layout' AND policyname = 'layout_owner'
  ) THEN
    CREATE POLICY layout_owner ON nexo.paper_layout
      USING (owner_id = nullif(current_setting('app.user_id', true), ''))
      WITH CHECK (owner_id = nullif(current_setting('app.user_id', true), ''));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'nexo' AND tablename = 'paper_workspace' AND policyname = 'workspace_owner'
  ) THEN
    CREATE POLICY workspace_owner ON nexo.paper_workspace
      USING (owner_id = nullif(current_setting('app.user_id', true), ''))
      WITH CHECK (owner_id = nullif(current_setting('app.user_id', true), ''));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'nexo' AND tablename = 'bot_lock' AND policyname = 'bot_lock_owner'
  ) THEN
    CREATE POLICY bot_lock_owner ON nexo.bot_lock
      USING (owner_id = nullif(current_setting('app.user_id', true), ''))
      WITH CHECK (owner_id = nullif(current_setting('app.user_id', true), ''));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'nexo' AND tablename = 'bot_runtime_log' AND policyname = 'bot_log_owner'
  ) THEN
    CREATE POLICY bot_log_owner ON nexo.bot_runtime_log
      USING (owner_id = nullif(current_setting('app.user_id', true), ''))
      WITH CHECK (owner_id = nullif(current_setting('app.user_id', true), ''));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'nexo' AND tablename = 'execution_orders' AND policyname = 'execution_orders_owner'
  ) THEN
    CREATE POLICY execution_orders_owner ON nexo.execution_orders
      USING (owner_id = nullif(current_setting('app.user_id', true), ''))
      WITH CHECK (owner_id = nullif(current_setting('app.user_id', true), ''));
  END IF;
END $$;

COMMIT;
