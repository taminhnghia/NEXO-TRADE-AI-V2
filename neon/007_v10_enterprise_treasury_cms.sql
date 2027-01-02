-- NEXO TRADE AI V10.0 — Additive Enterprise, Multi-Tenant, Treasury, HWM & CMS Migration
-- Strictly non-destructive: zero DROP, TRUNCATE, or DELETE statements.
-- Preserves all existing 001..006 tables, owner balances, positions, and history.

BEGIN;

CREATE SCHEMA IF NOT EXISTS nexo;

CREATE TABLE IF NOT EXISTS nexo.tenants (
  tenant_id TEXT PRIMARY KEY,
  member_email TEXT,
  role TEXT NOT NULL DEFAULT 'MEMBER',
  plan_id TEXT NOT NULL DEFAULT 'FREE',
  subscription_state TEXT NOT NULL DEFAULT 'FREE',
  country_code TEXT,
  risk_profile TEXT NOT NULL DEFAULT 'BALANCED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Non-destructively ensure the primary owner tenant row exists
INSERT INTO nexo.tenants (tenant_id, role, plan_id, subscription_state, risk_profile)
VALUES ('primary-owner', 'SUPER_ADMIN', 'PRIVATE', 'ACTIVE', 'BALANCED')
ON CONFLICT (tenant_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS nexo.billing_ledger (
  entry_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES nexo.tenants(tenant_id),
  category TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'VND',
  amount_minor BIGINT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('INFLOW', 'OUTFLOW', 'ADJUSTMENT')),
  reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  reference_id TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS nexo.performance_hwm_periods (
  period_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES nexo.tenants(tenant_id),
  attribution_source TEXT NOT NULL,
  opening_equity_minor BIGINT NOT NULL,
  closing_equity_minor BIGINT NOT NULL,
  deposits_minor BIGINT NOT NULL DEFAULT 0,
  withdrawals_minor BIGINT NOT NULL DEFAULT 0,
  adjusted_hwm_minor BIGINT NOT NULL,
  eligible_profit_minor BIGINT NOT NULL DEFAULT 0,
  fee_rate_pct NUMERIC(6,3) NOT NULL DEFAULT 0,
  fee_minor BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING_RECONCILIATION',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS nexo.corporate_treasury_funds (
  fund_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'USD',
  opening_minor BIGINT NOT NULL DEFAULT 0,
  inflow_minor BIGINT NOT NULL DEFAULT 0,
  outflow_minor BIGINT NOT NULL DEFAULT 0,
  reserved_minor BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS nexo.capital_allocations (
  allocation_id TEXT PRIMARY KEY,
  proposer_id TEXT NOT NULL,
  approver_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','REJECTED','EXECUTED','RECONCILED','CANCELLED')),
  distributable_minor BIGINT NOT NULL,
  trading_pct NUMERIC(6,3) NOT NULL,
  reserve_pct NUMERIC(6,3) NOT NULL,
  growth_pct NUMERIC(6,3) NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS nexo.cms_pages (
  slug TEXT PRIMARY KEY,
  title_vi TEXT NOT NULL,
  title_en TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT','PREVIEW','PUBLISHED','UNPUBLISHED','SCHEDULED')),
  active_version INTEGER NOT NULL DEFAULT 1,
  seo_title TEXT,
  seo_description TEXT,
  blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS nexo.cms_page_versions (
  slug TEXT NOT NULL REFERENCES nexo.cms_pages(slug),
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (slug, version)
);

CREATE TABLE IF NOT EXISTS nexo.enterprise_audit_log (
  audit_id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  previous_value JSONB,
  new_value JSONB,
  reason TEXT,
  approval_status TEXT NOT NULL DEFAULT 'RECORDED',
  correlation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enforce append-only immutability on financial ledger & audit log
CREATE OR REPLACE FUNCTION nexo.deny_immutable_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Immutable record: UPDATE/DELETE forbidden on %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_immutable ON nexo.enterprise_audit_log;
CREATE TRIGGER trg_audit_immutable
  BEFORE UPDATE OR DELETE ON nexo.enterprise_audit_log
  FOR EACH ROW EXECUTE FUNCTION nexo.deny_immutable_mutation();

DROP TRIGGER IF EXISTS trg_billing_ledger_immutable ON nexo.billing_ledger;
CREATE TRIGGER trg_billing_ledger_immutable
  BEFORE DELETE ON nexo.billing_ledger
  FOR EACH ROW EXECUTE FUNCTION nexo.deny_immutable_mutation();

-- Seed 8 segregated corporate treasury fund rows (zero balances, no fake revenue)
INSERT INTO nexo.corporate_treasury_funds (fund_id) VALUES
  ('OPERATING_TREASURY'),
  ('TAX_RESERVE'),
  ('REFUND_RESERVE'),
  ('EMERGENCY_RESERVE'),
  ('DEVELOPMENT_FUND'),
  ('MARKETING_FUND'),
  ('PROPRIETARY_TRADING_FUND'),
  ('RETAINED_EARNINGS')
ON CONFLICT (fund_id) DO NOTHING;

-- Enable & force RLS on sensitive multi-tenant / financial tables
ALTER TABLE nexo.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.billing_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.billing_ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.performance_hwm_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.performance_hwm_periods FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.corporate_treasury_funds ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.corporate_treasury_funds FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.capital_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.capital_allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE nexo.enterprise_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE nexo.enterprise_audit_log FORCE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_billing_ledger_tenant ON nexo.billing_ledger (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hwm_tenant ON nexo.performance_hwm_periods (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_created ON nexo.enterprise_audit_log (created_at DESC);

COMMIT;
