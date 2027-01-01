-- NEXO Trade AI V6.0.1 — Execution Bridge (Additive, idempotent migration).
-- Prerequisites: Apply neon/001_paper_journal.sql, neon/002_v590_cloud_sync_auth_bot.sql,
-- and neon/003_v592_autonomous_hardening.sql first.
-- Non-destructive: only adds tables and indexes for durable order idempotency,
-- unknown-order recovery, reconciliation tracking, and distributed auth rate limiting.
-- Never store exchange credentials, live API keys, or plaintext tokens in these tables.

BEGIN;

CREATE SCHEMA IF NOT EXISTS nexo;

-- 1. Durable order ledger & idempotency table for paper and Bitget Demo execution.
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

-- 2. Distributed auth rate limit buckets (persisted across cold starts & serverless instances).
CREATE TABLE IF NOT EXISTS nexo.auth_rate_limits (
  bucket_key text PRIMARY KEY,
  hits_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(hits_json) = 'array'),
  window_ms bigint NOT NULL CHECK (window_ms >= 1000),
  max_hits integer NOT NULL CHECK (max_hits >= 1),
  updated_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nexo_auth_rate_limits_updated
  ON nexo.auth_rate_limits (updated_at);

-- Row-Level Security matching 002_v590_cloud_sync_auth_bot.sql pattern.
ALTER TABLE nexo.execution_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.execution_orders FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'nexo'
      AND tablename = 'execution_orders'
      AND policyname = 'execution_orders_owner'
  ) THEN
    CREATE POLICY execution_orders_owner ON nexo.execution_orders
      USING (owner_id = nullif(current_setting('app.user_id', true), ''))
      WITH CHECK (owner_id = nullif(current_setting('app.user_id', true), ''));
  END IF;
END $$;

COMMIT;
