import { neon } from '@neondatabase/serverless';
import { APP_VERSION, PAPER_ONLY, LIVE_TRADING_ENABLED } from './_lib/constants.js';

const REQUIRED_RUNTIME_TABLES = [
  'auth_config',
  'auth_sessions',
  'paper_workspace',
  'bot_lock',
  'bot_runtime_log',
  'execution_orders',
  'auth_rate_limits',
];

const REQUIRED_BOT_LOCK_COLS = [
  'exec_id',
  'exec_lease_until',
  'fencing_token',
  'last_client_heartbeat_at',
  'last_server_heartbeat_at',
  'processed_exec_ids',
];

const REQUIRED_RLS_TABLES = [
  'paper_workspace',
  'bot_lock',
  'bot_runtime_log',
  'execution_orders',
];

const REQUIRED_MIGRATION = 'neon/005_v621_consolidated_idempotent.sql';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false });
  }
  if (!process.env.DATABASE_URL) {
    return res.status(503).json({
      ok: false,
      database: 'not_configured',
      schemaReady: false,
      requiredMigration: REQUIRED_MIGRATION,
      version: APP_VERSION,
      paperOnly: PAPER_ONLY,
      liveTradingEnabled: LIVE_TRADING_ENABLED,
    });
  }
  try {
    const sql = neon(process.env.DATABASE_URL);
    await sql`SELECT 1 AS ok`;
    const [tableRows, colRows, rlsRows] = await Promise.all([
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'nexo' AND table_type = 'BASE TABLE'`,
      sql`SELECT column_name FROM information_schema.columns WHERE table_schema = 'nexo' AND table_name = 'bot_lock'`,
      sql`SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'nexo' AND c.relkind = 'r'`,
    ]);
    const presentTables = new Set((tableRows || []).map((r) => r.table_name));
    const presentCols = new Set((colRows || []).map((r) => r.column_name));
    const rlsMap = new Map((rlsRows || []).map((r) => [r.table_name, r]));

    const missingTables = REQUIRED_RUNTIME_TABLES.filter((t) => !presentTables.has(t));
    const missingColumns = presentTables.has('bot_lock')
      ? REQUIRED_BOT_LOCK_COLS.filter((c) => !presentCols.has(c)).map((c) => `bot_lock.${c}`)
      : [];
    const rlsIssues = REQUIRED_RLS_TABLES.filter((t) => {
      if (!presentTables.has(t)) return false;
      const info = rlsMap.get(t);
      return !info || !info.rls_enabled || !info.rls_forced;
    }).map((t) => `nexo.${t}`);

    const schemaReady = missingTables.length === 0 && missingColumns.length === 0 && rlsIssues.length === 0;
    return res.status(schemaReady ? 200 : 503).json({
      ok: schemaReady,
      database: 'connected',
      schemaReady,
      missingTables,
      missingColumns,
      rlsIssues,
      requiredMigration: REQUIRED_MIGRATION,
      version: APP_VERSION,
      paperOnly: PAPER_ONLY,
      liveTradingEnabled: LIVE_TRADING_ENABLED,
    });
  } catch {
    return res.status(503).json({
      ok: false,
      database: 'unavailable',
      schemaReady: false,
      requiredMigration: REQUIRED_MIGRATION,
      version: APP_VERSION,
      paperOnly: PAPER_ONLY,
      liveTradingEnabled: LIVE_TRADING_ENABLED,
    });
  }
}
