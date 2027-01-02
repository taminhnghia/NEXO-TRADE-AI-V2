import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APP_VERSION, LIVE_TRADING_ENABLED, PAPER_ONLY } from '../api/_lib/constants.js';
import { createStorage } from '../api/_lib/storage.js';
import { createBotEngine } from '../api/_lib/botEngine.js';
import { createExecutionRouter } from '../api/_lib/execution.js';
import { createAuthHandler } from '../api/auth.js';
import { createSyncHandler } from '../api/sync.js';
import { createBotHandler } from '../api/bot.js';

function stripSqlComments(sql) {
  return sql
    .split(/\r?\n/)
    .map((line) => {
      const idx = line.indexOf('--');
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n');
}

function mockReq({ method = 'GET', url = '/', action = null, body = undefined, headers = {}, query = {} } = {}) {
  const normalized = {};
  for (const [k, v] of Object.entries(headers)) normalized[k.toLowerCase()] = v;
  const req = { method, url, query, params: {}, headers: normalized, secure: true, _nexoAction: action };
  if (body !== undefined) req.body = body;
  return req;
}

function mockRes() {
  const headers = {};
  let statusCode = 200;
  let payload = null;
  return {
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { statusCode = code; return this; },
    json(data) { payload = data; this.headersSent = true; return this; },
    get statusCode() { return statusCode; },
    get body() { return payload; },
    get headers() { return headers; },
  };
}

async function run() {
  // 0. Unified V10.0.0 invariants
  assert.equal(APP_VERSION, '10.0.0');
  assert.equal(PAPER_ONLY, true);
  assert.equal(LIVE_TRADING_ENABLED, false);
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(pkg.version, '10.0.0');
  const apiFiles = fs.readdirSync('api').filter((f) => f.endsWith('.js')).sort();
  assert.deepEqual(apiFiles, ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);
  assert.deepEqual(Object.keys(pkg.dependencies), ['@neondatabase/serverless']);

  // 1. Static audit of consolidated transactional idempotent SQL migration
  const rawSql = fs.readFileSync('neon/005_v621_consolidated_idempotent.sql', 'utf8');
  const body = stripSqlComments(rawSql);

  assert.match(body, /\bBEGIN\s*;/i, 'Migration must start a transaction');
  assert.match(body, /\bCOMMIT\s*;/i, 'Migration must commit its transaction');
  assert.equal(/\bDROP\b/i.test(body), false, 'Consolidated migration must contain ZERO DROP statements');
  assert.equal(/\bTRUNCATE\b/i.test(body), false, 'Consolidated migration must never TRUNCATE');
  assert.equal(/\bDELETE\s+FROM\b/i.test(body), false, 'Consolidated migration must never DELETE rows');
  assert.equal(/postgres(ql)?:\/\//i.test(body), false, 'Migration must never contain connection strings');
  assert.equal(/\b(api[_-]?key|secret|bearer)\b/i.test(body), false, 'Migration must never embed secrets');
  assert.equal(/UPDATE\s+nexo\.paper_workspace/i.test(body), false, 'Must never alter paper_workspace');
  assert.equal(/UPDATE\s+nexo\.paper_events/i.test(body), false, 'Must never alter paper_events');
  assert.equal(/UPDATE\s+nexo\.auth_sessions/i.test(body), false, 'Must never alter auth_sessions');
  assert.equal(/UPDATE\s+nexo\.auth_config/i.test(body), false, 'Must never alter auth_config');
  assert.match(body, /CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+nexo\s*;/i);

  const allTables = [
    'paper_sessions',
    'paper_events',
    'paper_layout',
    'auth_config',
    'auth_sessions',
    'paper_workspace',
    'bot_lock',
    'bot_runtime_log',
    'execution_orders',
    'auth_rate_limits',
  ];
  for (const t of allTables) {
    assert.match(
      body,
      new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+nexo\\.${t}\\b`, 'i'),
      `Missing CREATE TABLE IF NOT EXISTS nexo.${t}`
    );
  }

  for (const col of [
    'exec_id',
    'exec_lease_until',
    'fencing_token',
    'last_client_heartbeat_at',
    'last_server_heartbeat_at',
    'processed_exec_ids',
  ]) {
    assert.match(
      body,
      new RegExp(`ADD\\s+COLUMN\\s+IF\\s+NOT\\s+EXISTS\\s+${col}\\b`, 'i'),
      `Missing idempotent ADD COLUMN ${col}`
    );
  }

  for (const idx of [
    'idx_nexo_auth_sessions_owner',
    'idx_nexo_bot_runtime_log_owner',
    'idx_nexo_exec_orders_owner_status',
    'idx_nexo_exec_orders_owner_symbol',
    'idx_nexo_auth_rate_limits_updated',
  ]) {
    assert.match(
      body,
      new RegExp(`CREATE\\s+INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+${idx}\\b`, 'i'),
      `Missing index ${idx}`
    );
  }

  const rlsTables = [
    ['paper_sessions', 'session_owner'],
    ['paper_events', 'event_owner'],
    ['paper_layout', 'layout_owner'],
    ['paper_workspace', 'workspace_owner'],
    ['bot_lock', 'bot_lock_owner'],
    ['bot_runtime_log', 'bot_log_owner'],
    ['execution_orders', 'execution_orders_owner'],
  ];
  for (const [table, policy] of rlsTables) {
    assert.match(body, new RegExp(`ALTER\\s+TABLE\\s+nexo\\.${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'));
    assert.match(body, new RegExp(`ALTER\\s+TABLE\\s+nexo\\.${table}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'));
    assert.match(body, new RegExp(`CREATE\\s+POLICY\\s+${policy}\\s+ON\\s+nexo\\.${table}`, 'i'));
  }

  // Pre-auth tables must NOT have RLS enabled (queried before app.user_id exists)
  for (const preAuth of ['auth_config', 'auth_sessions', 'auth_rate_limits']) {
    assert.equal(
      new RegExp(`ALTER\\s+TABLE\\s+nexo\\.${preAuth}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i').test(body),
      false,
      `Pre-auth table nexo.${preAuth} must not force RLS`
    );
  }

  // 2. Runtime schema readiness checks & fail-closed trading controls
  const now = () => 1_855_000_000_000;
  const baseStorage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
  await baseStorage.init();
  assert.equal((await baseStorage.checkSchemaReadiness()).ready, true);

  const prevPass = process.env.ADMIN_PASSCODE;
  process.env.ADMIN_PASSCODE = 'NexoV621SchemaTest!';
  try {
    const authHandler = createAuthHandler({ storage: baseStorage, now });
    const loginRes = mockRes();
    await authHandler(
      mockReq({ method: 'POST', url: '/api/auth/login', body: { email: 'owner@nexotrade.local', password: process.env.ADMIN_PASSCODE } }),
      loginRes
    );
    assert.equal(loginRes.statusCode, 200);
    const authHeaders = { authorization: `Bearer ${loginRes.body.token}` };

    // Simulate production Neon missing nexo.execution_orders & nexo.auth_rate_limits
    const missingSchemaState = {
      ready: false,
      status: 'schema_missing',
      backend: 'neon-postgres',
      missingTables: ['execution_orders', 'auth_rate_limits'],
      missingColumns: [],
      rlsIssues: [],
      requiredMigration: 'neon/005_v621_consolidated_idempotent.sql',
      checkedAt: now(),
    };
    const missingSchemaStorage = {
      ...baseStorage,
      async checkSchemaReadiness() {
        return missingSchemaState;
      },
      async reserveExecutionOrder() {
        const e = new Error('relation "nexo.execution_orders" does not exist');
        e.code = '42P01';
        throw e;
      },
    };
    const router = createExecutionRouter({ mode: 'paper', storage: missingSchemaStorage, nowFn: now });
    const syncHandler = createSyncHandler({ storage: missingSchemaStorage, executionRouter: router, now });
    const botHandler = createBotHandler({
      storage: missingSchemaStorage,
      botEngine: createBotEngine(missingSchemaStorage, { executionRouter: router }),
      executionRouter: router,
      now,
    });

    // (a) GET /api/sync includes schemaReadiness.ready === false
    const syncGet = mockRes();
    await syncHandler(mockReq({ method: 'GET', url: '/api/sync', headers: authHeaders }), syncGet);
    assert.equal(syncGet.statusCode, 200);
    assert.equal(syncGet.body.version, '10.0.0');
    assert.equal(syncGet.body.schemaReadiness.ready, false);
    assert.deepEqual(syncGet.body.schemaReadiness.missingTables, ['execution_orders', 'auth_rate_limits']);

    // (b) Manual order fails closed with 503 DB_SCHEMA_MISSING & never mutates balance
    const wsBefore = await baseStorage.getWorkspace();
    const ordRes = mockRes();
    await syncHandler(
      mockReq({
        method: 'POST',
        action: 'place-chart-order',
        headers: authHeaders,
        body: { pair: 'ZECUSDT', side: 1, price: 100, margin: 10, lev: 5, stop: 99, target: 102 },
      }),
      ordRes
    );
    assert.equal(ordRes.statusCode, 503);
    assert.equal(ordRes.body.ok, false);
    assert.equal(ordRes.body.error, 'DB_SCHEMA_MISSING');
    assert.ok(ordRes.body.message.includes('005_v621_consolidated_idempotent.sql'));
    const wsAfter = await baseStorage.getWorkspace();
    assert.equal(wsAfter.state.cash, wsBefore.state.cash, 'Balance must be preserved');
    assert.equal(wsAfter.state.positions['Thủ công'], null, 'No partial position may be created');

    // (c) Raw PG 42P01 thrown directly inside sync handler maps cleanly to DB_SCHEMA_MISSING
    const bypassPrecheckStorage = {
      ...baseStorage,
      async checkSchemaReadiness() { return { ready: true, status: 'ready', missingTables: [], missingColumns: [], rlsIssues: [] }; },
      async reserveExecutionOrder() {
        const e = new Error('relation "nexo.execution_orders" does not exist');
        e.code = '42P01';
        throw e;
      },
      async getWorkspace() {
        const e = new Error('relation "nexo.paper_workspace" does not exist');
        e.code = '42P01';
        throw e;
      },
    };
    const sync42p01 = createSyncHandler({ storage: bypassPrecheckStorage, executionRouter: router, now });
    const r42 = mockRes();
    await sync42p01(mockReq({ method: 'GET', url: '/api/sync', headers: authHeaders }), r42);
    assert.equal(r42.statusCode, 503);
    assert.equal(r42.body.error, 'DB_SCHEMA_MISSING');

    // (d) BOT START/RESUME/TAKEOVER/demo-order-test blocked while STOP/EMERGENCY_STOP remain available
    for (const act of ['start', 'resume', 'takeover', 'demo-order-test']) {
      const rr = mockRes();
      await botHandler(mockReq({ method: 'POST', action: act, headers: authHeaders, body: {} }), rr);
      assert.equal(rr.statusCode, 503, `${act} must fail closed when schema missing`);
      assert.equal(rr.body.error, 'DB_SCHEMA_MISSING');
    }
    const stopRes = mockRes();
    await botHandler(mockReq({ method: 'POST', action: 'emergency-stop', headers: authHeaders, body: {} }), stopRes);
    assert.equal(stopRes.statusCode, 200, 'Emergency stop must remain available even when schema missing');

    // (e) risk-diagnostics surfaces schemaReadiness without crashing on missing execution_orders
    const diagRes = mockRes();
    await botHandler(mockReq({ method: 'GET', action: 'risk-diagnostics', headers: authHeaders }), diagRes);
    assert.equal(diagRes.statusCode, 200);
    assert.equal(diagRes.body.schemaReadiness.ready, false);
  } finally {
    if (prevPass === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prevPass;
  }

  // 3. Frontend readiness & safety checks
  const cloudSync = fs.readFileSync('public/cloud-sync.js', 'utf8');
  assert.ok(cloudSync.includes('V10.0.0'));
  assert.ok(cloudSync.includes('schemaReadiness'));
  assert.ok(cloudSync.includes('DB_SCHEMA_MISSING'));
  assert.equal(/\.innerHTML\b/.test(cloudSync), false);

  const futures = fs.readFileSync('public/futures.js', 'utf8');
  assert.ok(futures.includes('cloudSchemaReady'));
  assert.ok(futures.includes('DB_SCHEMA_MISSING'));

  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.ok(html.includes('V10.0.0'));
  assert.ok(html.includes('cloud-sync.js?v=10.0.0'));
  assert.equal(/6\.2\.0/.test(html), false, 'No stale 6.2.0 refs in index.html');

  console.log('V10.0.0 CONSOLIDATED DB MIGRATION & SCHEMA READINESS TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
