-- Additive, idempotent: no ledger data is deleted or reclassified.
BEGIN;
ALTER TABLE nexo.paper_workspace ADD COLUMN IF NOT EXISTS mode_active text CHECK (mode_active IN ('paper','bitget-demo'));
ALTER TABLE nexo.paper_workspace ADD COLUMN IF NOT EXISTS mode_profiles jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE nexo.paper_workspace ADD COLUMN IF NOT EXISTS mode_token text;
ALTER TABLE nexo.paper_workspace ADD COLUMN IF NOT EXISTS mode_started_at bigint;

CREATE OR REPLACE FUNCTION nexo.guard_mode_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.mode_token IS NULL OR current_setting('app.mode_operation', true) IS DISTINCT FROM OLD.mode_token THEN
    RAISE EXCEPTION 'MODE_OPERATION_REQUIRED' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION nexo.guard_mode_execution() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_mode text; operation_token text;
BEGIN
  SELECT mode_active, mode_token INTO current_mode, operation_token
    FROM nexo.paper_workspace WHERE owner_id = NEW.owner_id FOR SHARE;
  IF operation_token IS NULL OR current_setting('app.mode_operation', true) IS DISTINCT FROM operation_token THEN
    RAISE EXCEPTION 'MODE_OPERATION_REQUIRED' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' AND current_mode IS NOT NULL AND NEW.execution_mode <> current_mode THEN
    RAISE EXCEPTION 'MODE_MISMATCH' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION nexo.guard_mode_bot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_mode text; operation_token text;
BEGIN
  -- Protective STOP/PAUSE remain available even when operations are locked.
  IF NEW.exec_id IS NULL AND NEW.state <> 'RUNNING' THEN RETURN NEW; END IF;
  SELECT mode_active, mode_token INTO current_mode, operation_token
    FROM nexo.paper_workspace WHERE owner_id = NEW.owner_id FOR SHARE;
  IF operation_token IS NULL OR current_setting('app.mode_operation', true) IS DISTINCT FROM operation_token THEN
    RAISE EXCEPTION 'MODE_OPERATION_REQUIRED' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='nexo_mode_workspace_guard' AND tgrelid='nexo.paper_workspace'::regclass) THEN
    CREATE TRIGGER nexo_mode_workspace_guard BEFORE UPDATE OF state_json, imported_event_keys, mode_active, mode_profiles ON nexo.paper_workspace FOR EACH ROW EXECUTE FUNCTION nexo.guard_mode_workspace();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='nexo_mode_execution_guard' AND tgrelid='nexo.execution_orders'::regclass) THEN
    CREATE TRIGGER nexo_mode_execution_guard BEFORE INSERT OR UPDATE ON nexo.execution_orders FOR EACH ROW EXECUTE FUNCTION nexo.guard_mode_execution();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='nexo_mode_bot_guard' AND tgrelid='nexo.bot_lock'::regclass) THEN
    CREATE TRIGGER nexo_mode_bot_guard BEFORE UPDATE ON nexo.bot_lock FOR EACH ROW EXECUTE FUNCTION nexo.guard_mode_bot();
  END IF;
END $$;
COMMIT;
