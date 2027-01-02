import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { neon } from '@neondatabase/serverless';
import {
  BOT_EXEC_LEASE_TTL_MS,
  BOT_LEASE_TTL_MS,
  BOT_LOCK_ID,
  DEFAULT_OWNER_ID,
  defaultBotLock,
  defaultWorkspaceState,
  logEventKey,
  sanitizeWorkspaceState,
} from './constants.js';

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), '.data');
const DEFAULT_DATA_FILE = path.join(DEFAULT_DATA_DIR, 'nexo-store.json');

function defaultLocalStore(now = Date.now(), runtimeMode = 'SERVER_IN_PROCESS') {
  return {
    authConfig: null,
    sessions: {},
    workspace: {
      ownerId: DEFAULT_OWNER_ID,
      state: defaultWorkspaceState(now),
      importedEventKeys: [],
      revision: 1,
      updatedAt: now,
    },
    botLock: defaultBotLock(now, runtimeMode),
    executionOrders: {},
    rateLimits: {},
    logs: [],
  };
}

function mapExecutionOrderRow(r) {
  if (!r) return null;
  return {
    clientOid: r.client_oid,
    ownerId: r.owner_id,
    executionMode: r.execution_mode,
    source: r.source,
    action: r.action,
    symbol: r.symbol,
    side: r.side,
    orderType: r.order_type,
    qty: Number(r.qty),
    price: r.price !== null && r.price !== undefined ? Number(r.price) : null,
    reduceOnly: Boolean(r.reduce_only),
    status: r.status,
    exchangeOrderId: r.exchange_order_id ?? null,
    filledQty: Number(r.filled_qty || 0),
    avgPrice: r.avg_price !== null && r.avg_price !== undefined ? Number(r.avg_price) : null,
    fee: Number(r.fee || 0),
    responseJson: r.response_json ?? null,
    errorCode: r.error_code ?? null,
    errorMessage: r.error_message ?? null,
    recoveryAttempts: Number(r.recovery_attempts || 0),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapBotRow(r) {
  if (!r) return null;
  return {
    lockId: r.lock_id,
    ownerId: r.owner_id,
    state: r.state,
    ownerSessionId: r.owner_session_id,
    ownerDevice: r.owner_device,
    leaseUntil: r.lease_until !== null && r.lease_until !== undefined ? Number(r.lease_until) : null,
    lastHeartbeatAt: r.last_heartbeat_at !== null && r.last_heartbeat_at !== undefined ? Number(r.last_heartbeat_at) : null,
    lastClientHeartbeatAt:
      r.last_client_heartbeat_at !== null && r.last_client_heartbeat_at !== undefined
        ? Number(r.last_client_heartbeat_at)
        : r.last_heartbeat_at !== null && r.last_heartbeat_at !== undefined
          ? Number(r.last_heartbeat_at)
          : null,
    lastServerHeartbeatAt:
      r.last_server_heartbeat_at !== null && r.last_server_heartbeat_at !== undefined
        ? Number(r.last_server_heartbeat_at)
        : r.last_tick_at !== null && r.last_tick_at !== undefined
          ? Number(r.last_tick_at)
          : null,
    execId: r.exec_id ?? null,
    execLeaseUntil: r.exec_lease_until !== null && r.exec_lease_until !== undefined ? Number(r.exec_lease_until) : null,
    fencingToken: Number(r.fencing_token || 0),
    processedExecIds: Array.isArray(r.processed_exec_ids) ? r.processed_exec_ids : [],
    startedAt: r.started_at !== null && r.started_at !== undefined ? Number(r.started_at) : null,
    pausedAt: r.paused_at !== null && r.paused_at !== undefined ? Number(r.paused_at) : null,
    stoppedAt: r.stopped_at !== null && r.stopped_at !== undefined ? Number(r.stopped_at) : null,
    lastActionId: r.last_action_id ?? null,
    lastTickAt: r.last_tick_at !== null && r.last_tick_at !== undefined ? Number(r.last_tick_at) : null,
    tickCount: Number(r.tick_count || 0),
    lastError: r.last_error ?? null,
    runtimeMode: r.runtime_mode,
    revision: Number(r.revision || 1),
    updatedAt: Number(r.updated_at || Date.now()),
  };
}

function mapSessionRow(r) {
  if (!r) return null;
  return {
    tokenHash: r.token_hash,
    sessionId: r.session_id,
    ownerId: r.owner_id,
    email: r.email,
    deviceLabel: r.device_label,
    createdAt: Number(r.created_at),
    lastVerifiedLoginAt: Number(r.last_verified_login_at),
    lastSeenAt: Number(r.last_seen_at),
    revokedAt: r.revoked_at !== null && r.revoked_at !== undefined ? Number(r.revoked_at) : null,
  };
}

function appendUniqueExecId(list, execId, max = 100) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (!execId || arr.includes(execId)) return arr.slice(-max);
  arr.push(execId);
  return arr.slice(-max);
}

export function createStorage(options = {}) {
  const inMemory = !!options.inMemory;
  const runtimeMode =
    options.runtimeMode || (process.env.VERCEL ? 'VERCEL_CRON_COMPAT' : 'SERVER_IN_PROCESS');
  const isProduction =
    options.strictDatabase !== undefined
      ? !!options.strictDatabase
      : process.env.NODE_ENV === 'production' ||
        process.env.VERCEL === '1' ||
        process.env.VERCEL_ENV === 'production';
  const dataFile = options.dataFile || DEFAULT_DATA_FILE;
  const dataDir = path.dirname(dataFile);
  const databaseUrl =
    options.databaseUrl !== undefined
      ? String(options.databaseUrl || '').trim()
      : String(process.env.DATABASE_URL || '').trim();

  let sql = null;
  let backend = isProduction || databaseUrl ? 'neon-postgres' : 'local-preview';
  let connected = false;
  let dbFailureError = null;
  let warning = null;
  let initialized = false;
  let memory = defaultLocalStore(Date.now(), runtimeMode);
  let mutex = Promise.resolve();
  let schemaCache = null;
  const modeContext = new AsyncLocalStorage();
  function transaction(queries) {
    const token = modeContext.getStore();
    if (!token) return sql.transaction(queries);
    return sql.transaction([sql`SELECT set_config('app.mode_operation', ${token}, true)`, ...queries]).then(rows => rows.slice(1));
  }

  function withMutex(fn) {
    const run = mutex.then(fn, fn);
    mutex = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function assertDatabaseAvailable() {
    if (dbFailureError) {
      const err = new Error(dbFailureError);
      err.code = 'DATABASE_UNAVAILABLE';
      err.status = 503;
      throw err;
    }
  }

  function persistLocal() {
    if (inMemory) return;
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const tmp = `${dataFile}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(memory, null, 2), 'utf-8');
    fs.renameSync(tmp, dataFile);
  }

  function loadLocal() {
    if (inMemory) {
      memory = defaultLocalStore(Date.now(), runtimeMode);
      connected = true;
      return;
    }
    try {
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(dataFile)) {
        const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf-8'));
        const base = defaultLocalStore(Date.now(), runtimeMode);
        memory = {
          authConfig: parsed.authConfig || null,
          sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
          workspace: parsed.workspace
            ? {
                ownerId: parsed.workspace.ownerId || DEFAULT_OWNER_ID,
                state: sanitizeWorkspaceState(parsed.workspace.state, base.workspace.state),
                importedEventKeys: Array.isArray(parsed.workspace.importedEventKeys)
                  ? parsed.workspace.importedEventKeys.slice(-5000)
                  : [],
                revision: Number.isFinite(Number(parsed.workspace.revision))
                  ? Math.max(1, Number(parsed.workspace.revision))
                  : 1,
                updatedAt: Number.isFinite(Number(parsed.workspace.updatedAt))
                  ? Number(parsed.workspace.updatedAt)
                  : Date.now(),
              }
            : base.workspace,
          botLock: parsed.botLock
            ? {
                ...base.botLock,
                ...parsed.botLock,
                fencingToken: Number(parsed.botLock.fencingToken || 0),
                processedExecIds: Array.isArray(parsed.botLock.processedExecIds)
                  ? parsed.botLock.processedExecIds.slice(-100)
                  : [],
                runtimeMode,
              }
            : base.botLock,
          executionOrders:
            parsed.executionOrders && typeof parsed.executionOrders === 'object' && !Array.isArray(parsed.executionOrders)
              ? parsed.executionOrders
              : {},
          rateLimits:
            parsed.rateLimits && typeof parsed.rateLimits === 'object' && !Array.isArray(parsed.rateLimits)
              ? parsed.rateLimits
              : {},
          logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, 200) : [],
        };
        // Safety: on reboot, clear any orphaned execution lease and flag stale if expired.
        let dirty = false;
        if (memory.botLock.execId) {
          memory.botLock.execId = null;
          memory.botLock.execLeaseUntil = null;
          dirty = true;
        }
        if (
          memory.botLock.state === 'RUNNING' &&
          (!memory.botLock.leaseUntil || memory.botLock.leaseUntil < Date.now())
        ) {
          memory.botLock.state = 'STALE';
          memory.botLock.lastError = 'Server vừa khởi động lại — phiên BOT trước đó đã hết hạn lease.';
          dirty = true;
        }
        if (dirty) persistLocal();
      } else {
        memory = defaultLocalStore(Date.now(), runtimeMode);
        persistLocal();
      }
      connected = true;
    } catch (err) {
      warning = `Không đọc được kho cục bộ: ${err instanceof Error ? err.message : 'lỗi file'}`;
      memory = defaultLocalStore(Date.now(), runtimeMode);
      connected = false;
    }
  }

  async function init() {
    if (initialized && !dbFailureError) return;
    if (inMemory) {
      if (!initialized) {
        backend = 'in-memory-test';
        loadLocal();
        initialized = true;
      }
      return;
    }

    if (databaseUrl) {
      try {
        const client = neon(databaseUrl);
        await client`SELECT 1 AS ok`;
        sql = client;
        backend = 'neon-postgres';
        connected = true;
        dbFailureError = null;
        warning = null;
        await ensureInitialRowsNeon();
        initialized = true;
        return;
      } catch (err) {
        // P0.3: Fail closed when Neon is configured (never silently fall back to local JSON).
        sql = null;
        backend = 'neon-postgres';
        connected = false;
        dbFailureError = `Không kết nối được Neon PostgreSQL (${err instanceof Error ? err.message : 'lỗi mạng'}). Từ chối fallback dữ liệu cục bộ để bảo toàn tính nhất quán.`;
        warning = dbFailureError;
        initialized = true;
        return;
      }
    }

    if (isProduction) {
      // P0.3: Production must NEVER silently fall back to ephemeral local JSON.
      sql = null;
      backend = 'neon-postgres';
      connected = false;
      dbFailureError =
        'Production yêu cầu cấu hình DATABASE_URL (Neon PostgreSQL). Đã chặn fallback dữ liệu cục bộ.';
      warning = dbFailureError;
      initialized = true;
      return;
    }

    // Non-production preview without DATABASE_URL uses gitignored local JSON store.
    backend = 'local-preview';
    dbFailureError = null;
    warning =
      'Chưa cấu hình DATABASE_URL. Đang dùng kho cục bộ gitignored (.data/nexo-store.json) cho preview AIS.';
    loadLocal();
    initialized = true;
  }

  async function ensureInitialRowsNeon() {
    const now = Date.now();
    const state = defaultWorkspaceState(now);
    await transaction([
      sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
      sql`INSERT INTO nexo.paper_workspace (owner_id, state_json, imported_event_keys, revision, updated_at)
          VALUES (${DEFAULT_OWNER_ID}, ${JSON.stringify(state)}::jsonb, '[]'::jsonb, 1, ${now})
          ON CONFLICT (owner_id) DO NOTHING`,
      sql`INSERT INTO nexo.bot_lock (
            lock_id, owner_id, state, runtime_mode, stopped_at, tick_count, fencing_token, processed_exec_ids, revision, updated_at
          ) VALUES (
            ${BOT_LOCK_ID}, ${DEFAULT_OWNER_ID}, 'STOPPED', ${runtimeMode}, ${now}, 0, 0, '[]'::jsonb, 1, ${now}
          ) ON CONFLICT (lock_id) DO NOTHING`,
    ]);
  }

  function getInfo() {
    return {
      backend,
      connected,
      strictProduction: isProduction,
      runtimeMode,
      label:
        backend === 'neon-postgres' && connected
          ? 'Neon PostgreSQL (Đồng bộ Cloud)'
          : backend === 'neon-postgres' && !connected
            ? 'Neon PostgreSQL (Mất kết nối — fail closed)'
            : inMemory
              ? 'In-Memory Test Store'
              : 'Kho cục bộ preview (chưa đặt DATABASE_URL)',
      warning,
    };
  }

  // ---------- Auth Config ----------
  async function getAuthConfig() {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      const rows = await sql`
        SELECT config_id, owner_id, email, password_hash, salt, claimed_at
        FROM nexo.auth_config WHERE config_id = 'primary' LIMIT 1
      `;
      if (!rows.length) return null;
      const r = rows[0];
      return {
        ownerId: r.owner_id,
        email: r.email,
        passwordHash: r.password_hash,
        salt: r.salt,
        claimedAt: Number(r.claimed_at),
      };
    }
    return memory.authConfig ? { ...memory.authConfig } : null;
  }

  async function claimAuthConfig({ email, passwordHash, salt, claimedAt = Date.now() }) {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      const inserted = await sql`
        INSERT INTO nexo.auth_config (config_id, owner_id, email, password_hash, salt, claimed_at)
        VALUES ('primary', ${DEFAULT_OWNER_ID}, ${email}, ${passwordHash}, ${salt}, ${claimedAt})
        ON CONFLICT (config_id) DO NOTHING
        RETURNING config_id, owner_id, email, password_hash, salt, claimed_at
      `;
      if (!inserted.length) return { ok: false, error: 'ALREADY_CLAIMED' };
      const r = inserted[0];
      return {
        ok: true,
        config: {
          ownerId: r.owner_id,
          email: r.email,
          passwordHash: r.password_hash,
          salt: r.salt,
          claimedAt: Number(r.claimed_at),
        },
      };
    }
    return withMutex(async () => {
      if (memory.authConfig) return { ok: false, error: 'ALREADY_CLAIMED' };
      memory.authConfig = {
        ownerId: DEFAULT_OWNER_ID,
        email,
        passwordHash,
        salt,
        claimedAt,
      };
      persistLocal();
      return { ok: true, config: { ...memory.authConfig } };
    });
  }

  // ---------- Sessions ----------
  async function createSession({ tokenHash, sessionId, email, deviceLabel, now = Date.now() }) {
    await init();
    assertDatabaseAvailable();
    const row = {
      tokenHash,
      sessionId,
      ownerId: DEFAULT_OWNER_ID,
      email,
      deviceLabel,
      createdAt: now,
      lastVerifiedLoginAt: now,
      lastSeenAt: now,
      revokedAt: null,
    };
    if (sql) {
      await sql`
        INSERT INTO nexo.auth_sessions (
          token_hash, session_id, owner_id, email, device_label, created_at, last_verified_login_at, last_seen_at, revoked_at
        ) VALUES (
          ${row.tokenHash}, ${row.sessionId}, ${row.ownerId}, ${row.email}, ${row.deviceLabel},
          ${row.createdAt}, ${row.lastVerifiedLoginAt}, ${row.lastSeenAt}, NULL
        )
      `;
      return row;
    }
    return withMutex(async () => {
      memory.sessions[tokenHash] = row;
      persistLocal();
      return { ...row };
    });
  }

  async function getSessionByTokenHash(tokenHash) {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      const rows = await sql`
        SELECT token_hash, session_id, owner_id, email, device_label, created_at, last_verified_login_at, last_seen_at, revoked_at
        FROM nexo.auth_sessions WHERE token_hash = ${tokenHash} LIMIT 1
      `;
      return rows.length ? mapSessionRow(rows[0]) : null;
    }
    const found = memory.sessions[tokenHash];
    return found ? { ...found } : null;
  }

  async function getSessionById(sessionId) {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      const rows = await sql`
        SELECT token_hash, session_id, owner_id, email, device_label, created_at, last_verified_login_at, last_seen_at, revoked_at
        FROM nexo.auth_sessions WHERE session_id = ${sessionId} LIMIT 1
      `;
      return rows.length ? mapSessionRow(rows[0]) : null;
    }
    const found = Object.values(memory.sessions).find((s) => s.sessionId === sessionId);
    return found ? { ...found } : null;
  }

  async function listSessions(activeOnly = true) {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      const rows = activeOnly
        ? await sql`
            SELECT token_hash, session_id, owner_id, email, device_label, created_at, last_verified_login_at, last_seen_at, revoked_at
            FROM nexo.auth_sessions
            WHERE owner_id = ${DEFAULT_OWNER_ID} AND revoked_at IS NULL
            ORDER BY last_seen_at DESC LIMIT 50
          `
        : await sql`
            SELECT token_hash, session_id, owner_id, email, device_label, created_at, last_verified_login_at, last_seen_at, revoked_at
            FROM nexo.auth_sessions
            WHERE owner_id = ${DEFAULT_OWNER_ID}
            ORDER BY last_seen_at DESC LIMIT 50
          `;
      return rows.map((r) => {
        const s = mapSessionRow(r);
        return {
          sessionId: s.sessionId,
          email: s.email,
          deviceLabel: s.deviceLabel,
          createdAt: s.createdAt,
          lastVerifiedLoginAt: s.lastVerifiedLoginAt,
          lastSeenAt: s.lastSeenAt,
          revokedAt: s.revokedAt,
        };
      });
    }
    return Object.values(memory.sessions)
      .filter((s) => !activeOnly || !s.revokedAt)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, 50)
      .map((s) => ({
        sessionId: s.sessionId,
        email: s.email,
        deviceLabel: s.deviceLabel,
        createdAt: s.createdAt,
        lastVerifiedLoginAt: s.lastVerifiedLoginAt,
        lastSeenAt: s.lastSeenAt,
        revokedAt: s.revokedAt,
      }));
  }

  async function touchSession(tokenHash, now = Date.now()) {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      await sql`UPDATE nexo.auth_sessions SET last_seen_at = ${now} WHERE token_hash = ${tokenHash} AND revoked_at IS NULL`;
      return;
    }
    return withMutex(async () => {
      const s = memory.sessions[tokenHash];
      if (s && !s.revokedAt) {
        s.lastSeenAt = now;
        persistLocal();
      }
    });
  }

  async function revokeSessionById(sessionId, now = Date.now()) {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      const rows = await sql`
        UPDATE nexo.auth_sessions
        SET revoked_at = ${now}
        WHERE session_id = ${sessionId} AND revoked_at IS NULL
        RETURNING session_id
      `;
      return rows.length > 0;
    }
    return withMutex(async () => {
      const s = Object.values(memory.sessions).find((x) => x.sessionId === sessionId);
      if (!s || s.revokedAt) return false;
      s.revokedAt = now;
      persistLocal();
      return true;
    });
  }

  async function revokeSessionByTokenHash(tokenHash, now = Date.now()) {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      await sql`UPDATE nexo.auth_sessions SET revoked_at = ${now} WHERE token_hash = ${tokenHash} AND revoked_at IS NULL`;
      return;
    }
    return withMutex(async () => {
      const s = memory.sessions[tokenHash];
      if (s && !s.revokedAt) {
        s.revokedAt = now;
        persistLocal();
      }
    });
  }

  // ---------- Mode control (Neon only; optional additive migration) ----------
  async function getModeControl() {
    await init();
    assertDatabaseAvailable();
    if (!sql) return { supported: false, activeMode: null };
    try {
      const [, rows] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`SELECT mode_active, mode_profiles, mode_token IS NOT NULL AS busy, mode_started_at
              FROM nexo.paper_workspace WHERE owner_id = ${DEFAULT_OWNER_ID}`,
      ]);
      if (!rows.length) throw Error('Workspace missing');
      const row = rows[0];
      return { supported: true, activeMode: row.mode_active || null, profiles: row.mode_profiles || {}, busy: row.busy === true, startedAt: row.mode_started_at };
    } catch (err) {
      if (err?.code === '42703') return { supported: false, activeMode: null };
      throw err;
    }
  }
  async function acquireModeOperation(now = Date.now()) {
    const control = await getModeControl();
    if (!control.supported) return { supported: false, acquired: true, token: null };
    const token = crypto.randomUUID();
    const [, rows] = await transaction([
      sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
      sql`UPDATE nexo.paper_workspace SET mode_token = ${token}, mode_started_at = ${now}
            WHERE owner_id = ${DEFAULT_OWNER_ID} AND mode_token IS NULL
            RETURNING mode_active`,
    ]);
    return { supported: true, acquired: rows.length === 1, token, activeMode: rows[0]?.mode_active || null };
  }
  async function releaseModeOperation(token) {
    if (!token) return;
    await transaction([
      sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
      sql`UPDATE nexo.paper_workspace SET mode_token = NULL, mode_started_at = NULL
            WHERE owner_id = ${DEFAULT_OWNER_ID} AND mode_token = ${token}`,
    ]);
  }
  function inModeOperation(token, fn) { return modeContext.run(token, fn); }
  async function getModeSnapshot() {
    if (!sql || !modeContext.getStore()) throw Error('Mode operation required');
    const [, rows, history] = await transaction([
      sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
      sql`SELECT state_json, imported_event_keys, revision, mode_active, mode_profiles
            FROM nexo.paper_workspace WHERE owner_id = ${DEFAULT_OWNER_ID}`,
      sql`SELECT EXISTS(SELECT 1 FROM nexo.execution_orders WHERE owner_id = ${DEFAULT_OWNER_ID}
                AND status IN ('PENDING','SUBMITTED','OPEN','PARTIAL','UNKNOWN')) AS unresolved,
            EXISTS(SELECT 1 FROM nexo.execution_orders WHERE owner_id = ${DEFAULT_OWNER_ID}
                AND execution_mode = 'bitget-demo' AND (status <> 'REJECTED' OR filled_qty <> 0 OR exchange_order_id IS NOT NULL)) AS demo_history`,
    ]);
    const row = rows[0];
    return { state: row.state_json, importedEventKeys: row.imported_event_keys, revision: Number(row.revision), activeMode: row.mode_active, profiles: row.mode_profiles || {}, unresolved: history[0].unresolved, demoHistory: history[0].demo_history };
  }
  async function commitModeProfile({ targetMode, profiles, state, importedEventKeys, expectedRevision, now = Date.now() }) {
    const token = modeContext.getStore();
    if (!sql || !token || !['paper','bitget-demo'].includes(targetMode)) throw Error('Mode operation required');
    const [, rows] = await transaction([
      sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
      sql`UPDATE nexo.paper_workspace
          SET mode_active = ${targetMode}, mode_profiles = ${JSON.stringify(profiles)}::jsonb,
              state_json = ${JSON.stringify(state)}::jsonb, imported_event_keys = ${JSON.stringify(importedEventKeys)}::jsonb,
              revision = revision + 1, updated_at = ${now}
          WHERE owner_id = ${DEFAULT_OWNER_ID} AND mode_token = ${token} AND revision = ${expectedRevision}
            AND EXISTS (SELECT 1 FROM nexo.bot_lock WHERE lock_id = ${BOT_LOCK_ID} AND state = 'STOPPED' AND exec_id IS NULL)
          RETURNING revision`,
    ]);
    return rows.length === 1 ? { ok: true, revision: Number(rows[0].revision) } : { ok: false, error: 'MODE_SWITCH_CONFLICT' };
  }

  // ---------- Workspace (Unified Desktop <-> Mobile Sync) ----------
  async function getWorkspace() {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      const [, rows] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`SELECT owner_id, state_json, imported_event_keys, revision, updated_at
            FROM nexo.paper_workspace WHERE owner_id = ${DEFAULT_OWNER_ID} LIMIT 1`,
      ]);
      if (!rows.length) {
        await ensureInitialRowsNeon();
        return {
          ownerId: DEFAULT_OWNER_ID,
          state: defaultWorkspaceState(),
          importedEventKeys: [],
          revision: 1,
          updatedAt: Date.now(),
        };
      }
      const r = rows[0];
      return {
        ownerId: r.owner_id,
        state: sanitizeWorkspaceState(r.state_json),
        importedEventKeys: Array.isArray(r.imported_event_keys) ? r.imported_event_keys : [],
        revision: Number(r.revision || 1),
        updatedAt: Number(r.updated_at || Date.now()),
      };
    }
    return {
      ownerId: memory.workspace.ownerId,
      state: structuredClone(memory.workspace.state),
      importedEventKeys: [...memory.workspace.importedEventKeys],
      revision: memory.workspace.revision,
      updatedAt: memory.workspace.updatedAt,
    };
  }

  async function saveWorkspace(nextState, { expectedRevision = null, importedEventKeys = null, now = Date.now() } = {}) {
    await init();
    assertDatabaseAvailable();
    const current = await getWorkspace();
    const sanitized = sanitizeWorkspaceState(nextState, current.state);
    sanitized.updatedAt = now;
    const keys = Array.isArray(importedEventKeys) ? importedEventKeys.slice(-5000) : current.importedEventKeys;

    if (sql) {
      try {
        const queries = [
          sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
          expectedRevision !== null
            ? sql`UPDATE nexo.paper_workspace
                  SET state_json = ${JSON.stringify(sanitized)}::jsonb,
                      imported_event_keys = ${JSON.stringify(keys)}::jsonb,
                      revision = revision + 1,
                      updated_at = ${now}
                  WHERE owner_id = ${DEFAULT_OWNER_ID} AND revision = ${Number(expectedRevision)}
                  RETURNING owner_id, state_json, imported_event_keys, revision, updated_at`
            : sql`UPDATE nexo.paper_workspace
                  SET state_json = ${JSON.stringify(sanitized)}::jsonb,
                      imported_event_keys = ${JSON.stringify(keys)}::jsonb,
                      revision = revision + 1,
                      updated_at = ${now}
                  WHERE owner_id = ${DEFAULT_OWNER_ID}
                  RETURNING owner_id, state_json, imported_event_keys, revision, updated_at`,
        ];
        const [, updated] = await transaction(queries);
        if (!updated.length) {
          const latest = await getWorkspace();
          return {
            ok: false,
            status: 409,
            error: 'REVISION_CONFLICT',
            message: 'Dữ liệu Cloud đã được thiết bị khác cập nhật. Hãy đồng bộ lại trước khi ghi đè.',
            workspace: latest,
          };
        }
        const r = updated[0];
        return {
          ok: true,
          workspace: {
            ownerId: r.owner_id,
            state: sanitizeWorkspaceState(r.state_json),
            importedEventKeys: Array.isArray(r.imported_event_keys) ? r.imported_event_keys : [],
            revision: Number(r.revision),
            updatedAt: Number(r.updated_at),
          },
        };
      } catch (err) {
        return {
          ok: false,
          status: 503,
          error: 'DATABASE_UNAVAILABLE',
          message: `Không lưu được lên Neon PostgreSQL: ${err instanceof Error ? err.message : 'lỗi kết nối'}.`,
        };
      }
    }

    return withMutex(async () => {
      if (expectedRevision !== null && memory.workspace.revision !== Number(expectedRevision)) {
        return {
          ok: false,
          status: 409,
          error: 'REVISION_CONFLICT',
          message: 'Dữ liệu Cloud đã được thiết bị khác cập nhật. Hãy đồng bộ lại trước khi ghi đè.',
          workspace: {
            ownerId: memory.workspace.ownerId,
            state: structuredClone(memory.workspace.state),
            importedEventKeys: [...memory.workspace.importedEventKeys],
            revision: memory.workspace.revision,
            updatedAt: memory.workspace.updatedAt,
          },
        };
      }
      memory.workspace = {
        ownerId: DEFAULT_OWNER_ID,
        state: sanitized,
        importedEventKeys: keys,
        revision: memory.workspace.revision + 1,
        updatedAt: now,
      };
      persistLocal();
      return {
        ok: true,
        workspace: {
          ownerId: memory.workspace.ownerId,
          state: structuredClone(memory.workspace.state),
          importedEventKeys: [...memory.workspace.importedEventKeys],
          revision: memory.workspace.revision,
          updatedAt: memory.workspace.updatedAt,
        },
      };
    });
  }

  // Non-destructive, idempotent legacy nexo-futures-v4 import (never overwrites existing Cloud events).
  async function importLegacyWorkspace(legacyPayload, { now = Date.now() } = {}) {
    await init();
    assertDatabaseAvailable();
    const current = await getWorkspace();
    const existingKeys = new Set(current.importedEventKeys);
    for (const ev of current.state.logs) {
      const k = logEventKey(ev);
      if (k) existingKeys.add(k);
    }

    const incoming = sanitizeWorkspaceState(legacyPayload, current.state);
    const addedLogs = [];
    for (const ev of incoming.logs) {
      const k = logEventKey(ev);
      if (!k || existingKeys.has(k)) continue;
      existingKeys.add(k);
      addedLogs.push(ev);
    }

    const mergedLogs = [...addedLogs, ...current.state.logs]
      .sort((a, b) => Number(b.ts) - Number(a.ts))
      .slice(0, 5000);

    const cloudIsPristine =
      current.state.logs.length === 0 &&
      !current.state.positions.Bot &&
      !current.state.positions['Thủ công'] &&
      current.state.closed === 0;

    const mergedState = cloudIsPristine
      ? { ...incoming, logs: mergedLogs, updatedAt: now }
      : {
          ...current.state,
          logs: mergedLogs,
          positions: {
            Bot: current.state.positions.Bot || incoming.positions.Bot,
            'Thủ công': current.state.positions['Thủ công'] || incoming.positions['Thủ công'],
          },
          cycle: Math.max(current.state.cycle, incoming.cycle),
          closed: Math.max(current.state.closed, incoming.closed),
          wins: Math.max(current.state.wins, incoming.wins),
          updatedAt: now,
        };

    const res = await saveWorkspace(mergedState, {
      expectedRevision: current.revision,
      importedEventKeys: [...existingKeys].slice(-5000),
      now,
    });
    if (!res.ok) return res;
    await appendLog(
      'SYNC',
      'Nhập dữ liệu cục bộ V5.8.4 (idempotent)',
      `Thêm mới ${addedLogs.length} sự kiện nhật ký · Tổng ${mergedLogs.length}`,
      'good',
      now
    );
    return {
      ok: true,
      addedEvents: addedLogs.length,
      preservedCloud: !cloudIsPristine,
      workspace: res.workspace,
    };
  }

  // ---------- Atomic ONE BOT - ONE SESSION Lock ----------
  async function getBotLock() {
    await init();
    assertDatabaseAvailable();
    if (sql) {
      const [, rows] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`SELECT * FROM nexo.bot_lock WHERE lock_id = ${BOT_LOCK_ID} LIMIT 1`,
      ]);
      if (!rows.length) {
        await ensureInitialRowsNeon();
        return defaultBotLock(Date.now(), runtimeMode);
      }
      return mapBotRow(rows[0]);
    }
    return { ...memory.botLock, processedExecIds: [...(memory.botLock.processedExecIds || [])] };
  }

  async function applyBotAction({
    action,
    sessionId,
    deviceLabel,
    actionId = null,
    force = false,
    now = Date.now(),
    leaseTtlMs = BOT_LEASE_TTL_MS,
  }) {
    await init();
    assertDatabaseAvailable();
    const cleanActionId = actionId ? String(actionId).slice(0, 100) : null;

    const evaluateTransition = (current) => {
      if (cleanActionId && current.lastActionId === cleanActionId) {
        return { ok: true, idempotent: true, next: current };
      }
      const leaseExpired = !current.leaseUntil || current.leaseUntil <= now;
      const ownedByOther =
        !!current.ownerSessionId &&
        current.ownerSessionId !== sessionId &&
        !leaseExpired &&
        (current.state === 'RUNNING' || current.state === 'PAUSED');

      // P0.4: HEARTBEAT is strictly client presence — NEVER takes over another session (even if expired),
      // NEVER updates server tick heartbeat, and NEVER extends 48h authentication.
      if (action === 'HEARTBEAT') {
        if (current.state !== 'RUNNING' && current.state !== 'PAUSED') {
          return {
            ok: true,
            idempotent: false,
            next: { ...current, lastClientHeartbeatAt: now, lastHeartbeatAt: now, updatedAt: now },
          };
        }
        if (!current.ownerSessionId || current.ownerSessionId !== sessionId) {
          return {
            ok: false,
            status: 409,
            error: 'BOT_LOCKED_BY_OTHER_SESSION',
            message: `Heartbeat không được phép tiếp quản phiên BOT khác (${current.ownerDevice || 'Chưa sở hữu'}).`,
            bot: current,
          };
        }
        return {
          ok: true,
          idempotent: false,
          next: {
            ...current,
            ownerDevice: deviceLabel || current.ownerDevice,
            lastHeartbeatAt: now,
            lastClientHeartbeatAt: now,
            leaseUntil: now + leaseTtlMs,
            revision: current.revision + 1,
            updatedAt: now,
          },
        };
      }

      // All state-mutating actions increment fencingToken and invalidate any in-flight tick execId!
      const nextFencing = Number(current.fencingToken || 0) + 1;

      if (action === 'START' || action === 'RESUME') {
        if (ownedByOther) {
          const remainSec = Math.max(1, Math.ceil((current.leaseUntil - now) / 1000));
          return {
            ok: false,
            status: 409,
            error: 'BOT_LOCKED_BY_OTHER_SESSION',
            message: `ONE BOT – ONE SESSION: Đang chạy trên ${current.ownerDevice || 'thiết bị khác'} (còn ${remainSec}s lease).`,
            bot: current,
          };
        }
        return {
          ok: true,
          idempotent: false,
          next: {
            ...current,
            state: 'RUNNING',
            ownerSessionId: sessionId,
            ownerDevice: deviceLabel || 'Thiết bị',
            leaseUntil: now + leaseTtlMs,
            lastHeartbeatAt: now,
            lastClientHeartbeatAt: now,
            execId: null,
            execLeaseUntil: null,
            fencingToken: nextFencing,
            startedAt: action === 'START' || !current.startedAt ? now : current.startedAt,
            pausedAt: null,
            lastActionId: cleanActionId,
            lastError: null,
            runtimeMode,
            revision: current.revision + 1,
            updatedAt: now,
          },
        };
      }

      if (action === 'TAKEOVER') {
        if (ownedByOther && !force) {
          const remainSec = Math.max(1, Math.ceil((current.leaseUntil - now) / 1000));
          return {
            ok: false,
            status: 409,
            error: 'BOT_LOCK_NOT_EXPIRED',
            message: `Phiên ${current.ownerDevice || 'khác'} vẫn đang giữ lease (${remainSec}s). Xác nhận tiếp quản bắt buộc nếu muốn chuyển quyền ngay.`,
            bot: current,
          };
        }
        return {
          ok: true,
          idempotent: false,
          next: {
            ...current,
            state: current.state === 'RUNNING' || current.state === 'STALE' ? 'RUNNING' : 'PAUSED',
            ownerSessionId: sessionId,
            ownerDevice: deviceLabel || 'Thiết bị',
            leaseUntil: now + leaseTtlMs,
            lastHeartbeatAt: now,
            lastClientHeartbeatAt: now,
            execId: null,
            execLeaseUntil: null,
            fencingToken: nextFencing,
            lastActionId: cleanActionId,
            lastError: null,
            runtimeMode,
            revision: current.revision + 1,
            updatedAt: now,
          },
        };
      }

      if (action === 'PAUSE') {
        if (ownedByOther && !force) {
          return {
            ok: false,
            status: 409,
            error: 'BOT_LOCKED_BY_OTHER_SESSION',
            message: `Chỉ thiết bị đang giữ khóa (${current.ownerDevice || 'khác'}) mới có thể tạm dừng bình thường.`,
            bot: current,
          };
        }
        return {
          ok: true,
          idempotent: false,
          next: {
            ...current,
            state: 'PAUSED',
            ownerSessionId: current.ownerSessionId || sessionId,
            ownerDevice: current.ownerDevice || deviceLabel,
            pausedAt: now,
            leaseUntil: now + leaseTtlMs,
            lastHeartbeatAt: now,
            lastClientHeartbeatAt: now,
            execId: null,
            execLeaseUntil: null,
            fencingToken: nextFencing,
            lastActionId: cleanActionId,
            revision: current.revision + 1,
            updatedAt: now,
          },
        };
      }

      if (action === 'STOP') {
        if (ownedByOther && !force) {
          return {
            ok: false,
            status: 409,
            error: 'BOT_LOCKED_BY_OTHER_SESSION',
            message: `BOT đang thuộc về ${current.ownerDevice || 'thiết bị khác'}. Dùng dừng bắt buộc để thu hồi khóa.`,
            bot: current,
          };
        }
        return {
          ok: true,
          idempotent: false,
          next: {
            ...current,
            state: 'STOPPED',
            ownerSessionId: null,
            ownerDevice: null,
            leaseUntil: null,
            execId: null,
            execLeaseUntil: null,
            fencingToken: nextFencing,
            stoppedAt: now,
            lastActionId: cleanActionId,
            lastError: null,
            revision: current.revision + 1,
            updatedAt: now,
          },
        };
      }

      return { ok: false, status: 400, error: 'INVALID_ACTION', message: 'Thao tác BOT không hợp lệ.' };
    };

    if (sql) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const current = await getBotLock();
        const decision = evaluateTransition(current);
        if (!decision.ok) return decision;
        if (decision.idempotent) return { ok: true, idempotent: true, bot: current };
        const n = decision.next;
        const [, updated] = await transaction([
          sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
          sql`UPDATE nexo.bot_lock
              SET state = ${n.state},
                  owner_session_id = ${n.ownerSessionId},
                  owner_device = ${n.ownerDevice},
                  lease_until = ${n.leaseUntil},
                  last_heartbeat_at = ${n.lastHeartbeatAt},
                  last_client_heartbeat_at = ${n.lastClientHeartbeatAt},
                  exec_id = ${n.execId},
                  exec_lease_until = ${n.execLeaseUntil},
                  fencing_token = ${n.fencingToken},
                  started_at = ${n.startedAt},
                  paused_at = ${n.pausedAt},
                  stopped_at = ${n.stoppedAt},
                  last_action_id = ${n.lastActionId},
                  last_error = ${n.lastError},
                  runtime_mode = ${n.runtimeMode},
                  revision = revision + 1,
                  updated_at = ${n.updatedAt}
              WHERE lock_id = ${BOT_LOCK_ID} AND revision = ${current.revision}
              RETURNING *`,
        ]);
        if (updated.length) {
          return { ok: true, idempotent: false, bot: mapBotRow(updated[0]) };
        }
      }
      const latest = await getBotLock();
      return {
        ok: false,
        status: 409,
        error: 'BOT_LOCK_CONTENTION',
        message: 'Xung đột thao tác BOT đồng thời trên nhiều thiết bị. Vui lòng thử lại.',
        bot: latest,
      };
    }

    return withMutex(async () => {
      const decision = evaluateTransition(memory.botLock);
      if (!decision.ok) return decision;
      if (decision.idempotent) return { ok: true, idempotent: true, bot: { ...memory.botLock } };
      memory.botLock = decision.next;
      persistLocal();
      return { ok: true, idempotent: false, bot: { ...memory.botLock } };
    });
  }

  // ---------- P0.2: Distributed Execution Lock with Lease & Fencing Token ----------
  async function acquireExecutionLock({ now = Date.now(), leaseTtlMs = BOT_EXEC_LEASE_TTL_MS, requestedExecId = null } = {}) {
    await init();
    assertDatabaseAvailable();
    const execId = requestedExecId ? String(requestedExecId).slice(0, 100) : `exec-${now}-${crypto.randomUUID().slice(0, 8)}`;

    if (sql) {
      const [, rows] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`UPDATE nexo.bot_lock
            SET exec_id = ${execId},
                exec_lease_until = ${now + leaseTtlMs},
                fencing_token = COALESCE(fencing_token, 0) + 1,
                revision = revision + 1,
                updated_at = ${now}
            WHERE lock_id = ${BOT_LOCK_ID}
              AND (exec_id IS NULL OR exec_lease_until IS NULL OR exec_lease_until <= ${now})
              AND NOT (processed_exec_ids @> ${JSON.stringify([execId])}::jsonb)
            RETURNING *`,
      ]);
      if (!rows.length) {
        const current = await getBotLock();
        if (Array.isArray(current.processedExecIds) && current.processedExecIds.includes(execId)) {
          return { ok: false, status: 409, error: 'DUPLICATE_EXECUTION_ID', message: 'Nhịp thực thi này đã được xử lý trước đó.', bot: current };
        }
        return {
          ok: false,
          status: 409,
          error: 'EXECUTION_LOCK_BUSY',
          message: 'Đang có tiến trình server tick khác nắm khóa thực thi.',
          bot: current,
        };
      }
      const mapped = mapBotRow(rows[0]);
      return { ok: true, execId, fencingToken: mapped.fencingToken, bot: mapped };
    }

    return withMutex(async () => {
      const cur = memory.botLock;
      if (Array.isArray(cur.processedExecIds) && cur.processedExecIds.includes(execId)) {
        return { ok: false, status: 409, error: 'DUPLICATE_EXECUTION_ID', message: 'Nhịp thực thi này đã được xử lý trước đó.', bot: { ...cur } };
      }
      if (cur.execId && cur.execLeaseUntil && cur.execLeaseUntil > now) {
        return {
          ok: false,
          status: 409,
          error: 'EXECUTION_LOCK_BUSY',
          message: 'Đang có tiến trình server tick khác nắm khóa thực thi.',
          bot: { ...cur },
        };
      }
      cur.execId = execId;
      cur.execLeaseUntil = now + leaseTtlMs;
      cur.fencingToken = Number(cur.fencingToken || 0) + 1;
      cur.revision = Number(cur.revision || 1) + 1;
      cur.updatedAt = now;
      persistLocal();
      return { ok: true, execId, fencingToken: cur.fencingToken, bot: { ...cur } };
    });
  }

  async function releaseExecutionLock({ execId, fencingToken, now = Date.now() }) {
    await init();
    if (!execId || dbFailureError) return false;
    if (sql) {
      try {
        const [, rows] = await transaction([
          sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
          sql`UPDATE nexo.bot_lock
              SET exec_id = NULL,
                  exec_lease_until = NULL,
                  updated_at = ${now}
              WHERE lock_id = ${BOT_LOCK_ID}
                AND exec_id = ${execId}
                AND fencing_token = ${Number(fencingToken)}
              RETURNING lock_id`,
        ]);
        return rows.length > 0;
      } catch {
        return false;
      }
    }
    return withMutex(async () => {
      if (memory.botLock.execId === execId && Number(memory.botLock.fencingToken) === Number(fencingToken)) {
        memory.botLock.execId = null;
        memory.botLock.execLeaseUntil = null;
        memory.botLock.updatedAt = now;
        persistLocal();
        return true;
      }
      return false;
    });
  }

  // P0.2 + P0.3: Single atomic fenced commit of workspace state + bot lock + audit log.
  async function commitBotTickAtomic({
    execId,
    fencingToken,
    expectedWorkspaceRevision,
    nextState = null,
    stateMutated = false,
    lastError = null,
    nextBotState = null,
    renewLease = true,
    recordTick = true,
    logEntry = null,
    now = Date.now(),
  }) {
    await init();
    assertDatabaseAvailable();
    const leaseUntil = renewLease ? now + BOT_LEASE_TTL_MS : null;

    if (sql) {
      try {
        // Verify fencing & revision atomically inside ONE Neon transaction.
        const currentLock = await getBotLock();
        if (currentLock.execId !== execId || Number(currentLock.fencingToken) !== Number(fencingToken)) {
          return {
            ok: false,
            status: 409,
            error: 'STALE_FENCING_TOKEN',
            message: 'Nhịp tick cũ đã mất quyền thực thi (STOP/PAUSE/TAKEOVER xảy ra trong lúc chạy).',
            bot: currentLock,
          };
        }
        const nextExecList = appendUniqueExecId(currentLock.processedExecIds, execId, 100);
        const queries = [sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`];
        let wsQueryIdx = -1;

        if (stateMutated && nextState) {
          const sanitized = sanitizeWorkspaceState(nextState);
          sanitized.updatedAt = now;
          wsQueryIdx = queries.length;
          queries.push(
            sql`UPDATE nexo.paper_workspace
                SET state_json = ${JSON.stringify(sanitized)}::jsonb,
                    revision = revision + 1,
                    updated_at = ${now}
                WHERE owner_id = ${DEFAULT_OWNER_ID}
                  AND revision = ${Number(expectedWorkspaceRevision)}
                  AND EXISTS (
                    SELECT 1 FROM nexo.bot_lock
                    WHERE lock_id = ${BOT_LOCK_ID}
                      AND exec_id = ${execId}
                      AND fencing_token = ${Number(fencingToken)}
                  )
                RETURNING owner_id, state_json, imported_event_keys, revision, updated_at`
          );
        }

        const lockQueryIdx = queries.length;
        queries.push(
          sql`UPDATE nexo.bot_lock
              SET exec_id = NULL,
                  exec_lease_until = NULL,
                  last_tick_at = CASE WHEN ${recordTick} THEN ${now} ELSE last_tick_at END,
                  last_server_heartbeat_at = CASE WHEN ${recordTick} THEN ${now} ELSE last_server_heartbeat_at END,
                  tick_count = CASE WHEN ${recordTick} THEN tick_count + 1 ELSE tick_count END,
                  last_error = ${lastError},
                  state = COALESCE(${nextBotState}, state),
                  lease_until = CASE
                    WHEN ${renewLease} AND COALESCE(${nextBotState}, state) = 'RUNNING' THEN ${leaseUntil}
                    ELSE lease_until
                  END,
                  processed_exec_ids = ${JSON.stringify(nextExecList)}::jsonb,
                  revision = revision + 1,
                  updated_at = ${now}
              WHERE lock_id = ${BOT_LOCK_ID}
                AND exec_id = ${execId}
                AND fencing_token = ${Number(fencingToken)}
                AND (
                  ${!stateMutated}
                  OR EXISTS (
                    SELECT 1 FROM nexo.paper_workspace
                    WHERE owner_id = ${DEFAULT_OWNER_ID}
                      AND revision = ${Number(expectedWorkspaceRevision) + 1}
                  )
                )
              RETURNING *`
        );

        if (logEntry) {
          const eventId = logEntry.id || `ticklog-${execId}`;
          queries.push(
            sql`INSERT INTO nexo.bot_runtime_log (event_id, owner_id, kind, title, detail, level, created_at)
                SELECT ${eventId}, ${DEFAULT_OWNER_ID}, ${String(logEntry.kind).slice(0, 24)},
                       ${String(logEntry.title).slice(0, 140)}, ${String(logEntry.detail || '').slice(0, 400)},
                       ${['info', 'good', 'bad'].includes(logEntry.level) ? logEntry.level : 'info'}, ${now}
                WHERE EXISTS (
                  SELECT 1 FROM nexo.bot_lock
                  WHERE lock_id = ${BOT_LOCK_ID}
                    AND fencing_token = ${Number(fencingToken)}
                    AND processed_exec_ids @> ${JSON.stringify([execId])}::jsonb
                )
                ON CONFLICT (event_id) DO NOTHING`
          );
        }

        const results = await transaction(queries);
        const wsUpdated = wsQueryIdx >= 0 ? results[wsQueryIdx] : null;
        const lockUpdated = results[lockQueryIdx];

        if (stateMutated && (!wsUpdated || !wsUpdated.length)) {
          const latestLock = await getBotLock();
          if (latestLock.execId !== execId || Number(latestLock.fencingToken) !== Number(fencingToken)) {
            return {
              ok: false,
              status: 409,
              error: 'STALE_FENCING_TOKEN',
              message: 'Nhịp tick cũ bị hủy do trạng thái BOT đã thay đổi.',
              bot: latestLock,
            };
          }
          return {
            ok: false,
            status: 409,
            error: 'REVISION_CONFLICT',
            message: 'Dữ liệu Cloud đã thay đổi trong lúc tick đang chạy — không ghi nhận giao dịch trùng.',
            bot: latestLock,
          };
        }

        if (!lockUpdated || !lockUpdated.length) {
          const latestLock = await getBotLock();
          return {
            ok: false,
            status: 409,
            error: 'STALE_FENCING_TOKEN',
            message: 'Khóa thực thi đã bị thu hồi trước khi commit nhịp tick.',
            bot: latestLock,
          };
        }

        return {
          ok: true,
          bot: mapBotRow(lockUpdated[0]),
          workspace:
            wsUpdated && wsUpdated.length
              ? {
                  ownerId: wsUpdated[0].owner_id,
                  state: sanitizeWorkspaceState(wsUpdated[0].state_json),
                  importedEventKeys: Array.isArray(wsUpdated[0].imported_event_keys) ? wsUpdated[0].imported_event_keys : [],
                  revision: Number(wsUpdated[0].revision),
                  updatedAt: Number(wsUpdated[0].updated_at),
                }
              : null,
        };
      } catch (err) {
        return {
          ok: false,
          status: 503,
          error: 'DATABASE_UNAVAILABLE',
          message: `Lỗi commit atomic lên Neon: ${err instanceof Error ? err.message : 'lỗi mạng'}.`,
        };
      }
    }

    return withMutex(async () => {
      const curLock = memory.botLock;
      if (curLock.execId !== execId || Number(curLock.fencingToken) !== Number(fencingToken)) {
        return {
          ok: false,
          status: 409,
          error: 'STALE_FENCING_TOKEN',
          message: 'Nhịp tick cũ đã mất quyền thực thi (STOP/PAUSE/TAKEOVER xảy ra trong lúc chạy).',
          bot: { ...curLock },
        };
      }
      if (stateMutated && memory.workspace.revision !== Number(expectedWorkspaceRevision)) {
        return {
          ok: false,
          status: 409,
          error: 'REVISION_CONFLICT',
          message: 'Dữ liệu Cloud đã thay đổi trong lúc tick đang chạy — không ghi nhận giao dịch trùng.',
          bot: { ...curLock },
        };
      }

      let updatedWorkspace = null;
      if (stateMutated && nextState) {
        const sanitized = sanitizeWorkspaceState(nextState, memory.workspace.state);
        sanitized.updatedAt = now;
        memory.workspace = {
          ownerId: DEFAULT_OWNER_ID,
          state: sanitized,
          importedEventKeys: [...memory.workspace.importedEventKeys],
          revision: memory.workspace.revision + 1,
          updatedAt: now,
        };
        updatedWorkspace = {
          ownerId: memory.workspace.ownerId,
          state: structuredClone(memory.workspace.state),
          importedEventKeys: [...memory.workspace.importedEventKeys],
          revision: memory.workspace.revision,
          updatedAt: memory.workspace.updatedAt,
        };
      }

      curLock.execId = null;
      curLock.execLeaseUntil = null;
      if (recordTick) {
        curLock.lastTickAt = now;
        curLock.lastServerHeartbeatAt = now;
        curLock.tickCount = Number(curLock.tickCount || 0) + 1;
      }
      curLock.lastError = lastError;
      if (nextBotState) curLock.state = nextBotState;
      if (renewLease && curLock.state === 'RUNNING') {
        curLock.leaseUntil = leaseUntil;
      }
      curLock.processedExecIds = appendUniqueExecId(curLock.processedExecIds, execId, 100);
      curLock.revision = Number(curLock.revision || 1) + 1;
      curLock.updatedAt = now;

      if (logEntry) {
        const eventId = logEntry.id || `ticklog-${execId}`;
        if (!memory.logs.some((x) => x.id === eventId)) {
          memory.logs.unshift({
            id: eventId,
            kind: String(logEntry.kind).slice(0, 24),
            title: String(logEntry.title).slice(0, 140),
            detail: String(logEntry.detail || '').slice(0, 400),
            level: ['info', 'good', 'bad'].includes(logEntry.level) ? logEntry.level : 'info',
            createdAt: now,
          });
          if (memory.logs.length > 200) memory.logs.length = 200;
        }
      }

      persistLocal();
      return {
        ok: true,
        bot: { ...curLock, processedExecIds: [...curLock.processedExecIds] },
        workspace: updatedWorkspace,
      };
    });
  }

  // ---------- Audit Log ----------
  async function appendLog(kind, title, detail = '', level = 'info', now = Date.now(), eventId = null) {
    await init();
    assertDatabaseAvailable();
    const event = {
      id: eventId || crypto.randomUUID(),
      kind: String(kind).slice(0, 24),
      title: String(title).slice(0, 140),
      detail: String(detail || '').slice(0, 400),
      level: ['info', 'good', 'bad'].includes(level) ? level : 'info',
      createdAt: now,
    };
    if (sql) {
      await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`INSERT INTO nexo.bot_runtime_log (event_id, owner_id, kind, title, detail, level, created_at)
            VALUES (${event.id}, ${DEFAULT_OWNER_ID}, ${event.kind}, ${event.title}, ${event.detail}, ${event.level}, ${event.createdAt})
            ON CONFLICT (event_id) DO NOTHING`,
      ]);
      return event;
    }
    return withMutex(async () => {
      if (!memory.logs.some((x) => x.id === event.id)) {
        memory.logs.unshift(event);
        if (memory.logs.length > 200) memory.logs.length = 200;
        persistLocal();
      }
      return event;
    });
  }

  async function listLogs(limit = 40) {
    await init();
    assertDatabaseAvailable();
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 40));
    if (sql) {
      const [, rows] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`SELECT event_id, kind, title, detail, level, created_at
            FROM nexo.bot_runtime_log
            WHERE owner_id = ${DEFAULT_OWNER_ID}
            ORDER BY created_at DESC LIMIT ${safeLimit}`,
      ]);
      return rows.map((r) => ({
        id: r.event_id,
        kind: r.kind,
        title: r.title,
        detail: r.detail,
        level: r.level,
        createdAt: Number(r.created_at),
      }));
    }
    return memory.logs.slice(0, safeLimit);
  }

  // ---------- V6.0.1: Durable Execution Order Ledger & Idempotency ----------
  async function reserveExecutionOrder(input = {}) {
    await init();
    assertDatabaseAvailable();
    const now = Number.isFinite(Number(input.now)) ? Number(input.now) : Date.now();
    const clientOid = String(input.clientOid || '').trim().slice(0, 64);
    if (!clientOid) {
      return { ok: false, duplicate: false, error: 'MISSING_CLIENT_OID', message: 'Thiếu clientOid để chống lệnh trùng.' };
    }
    const mode = input.executionMode === 'bitget-demo' ? 'bitget-demo' : 'paper';
    const source = ['Bot', 'Thủ công', 'Hedge'].includes(input.source) ? input.source : 'Thủ công';
    const action = ['ENTRY', 'EXIT', 'LIMIT_EXIT', 'CANCEL'].includes(input.action) ? input.action : 'ENTRY';
    const symbol = String(input.symbol || 'ZECUSDT').toUpperCase().slice(0, 20);
    const side = String(input.side || 'buy').toLowerCase() === 'sell' ? 'sell' : 'buy';
    const orderType = String(input.orderType || 'market').toLowerCase() === 'limit' ? 'limit' : 'market';
    const qty = Number(input.qty);
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, duplicate: false, error: 'INVALID_QTY', message: 'Khối lượng lệnh không hợp lệ.' };
    }
    const price = input.price != null && Number.isFinite(Number(input.price)) ? Number(input.price) : null;
    const reduceOnly = Boolean(input.reduceOnly);

    const record = {
      clientOid,
      ownerId: DEFAULT_OWNER_ID,
      executionMode: mode,
      source,
      action,
      symbol,
      side,
      orderType,
      qty,
      price,
      reduceOnly,
      status: 'PENDING',
      exchangeOrderId: null,
      filledQty: 0,
      avgPrice: null,
      fee: 0,
      responseJson: null,
      errorCode: null,
      errorMessage: null,
      recoveryAttempts: 0,
      createdAt: now,
      updatedAt: now,
    };

    if (sql) {
      const [, inserted] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`INSERT INTO nexo.execution_orders (
              client_oid, owner_id, execution_mode, source, action, symbol, side, order_type,
              qty, price, reduce_only, status, exchange_order_id, filled_qty, avg_price, fee,
              response_json, error_code, error_message, recovery_attempts, created_at, updated_at
            ) VALUES (
              ${record.clientOid}, ${record.ownerId}, ${record.executionMode}, ${record.source},
              ${record.action}, ${record.symbol}, ${record.side}, ${record.orderType},
              ${record.qty}, ${record.price}, ${record.reduceOnly}, 'PENDING', NULL, 0, NULL, 0,
              NULL, NULL, NULL, 0, ${record.createdAt}, ${record.updatedAt}
            )
            ON CONFLICT (client_oid) DO NOTHING
            RETURNING *`,
      ]);
      if (inserted.length) {
        return { ok: true, duplicate: false, order: mapExecutionOrderRow(inserted[0]) };
      }
      const existing = await getExecutionOrder(clientOid);
      return { ok: false, duplicate: true, order: existing };
    }

    return withMutex(async () => {
      if (!memory.executionOrders || typeof memory.executionOrders !== 'object') {
        memory.executionOrders = {};
      }
      const existing = memory.executionOrders[clientOid];
      if (existing) {
        return { ok: false, duplicate: true, order: structuredClone(existing) };
      }
      memory.executionOrders[clientOid] = record;
      // Keep local preview store bounded while never evicting active/unknown orders.
      const keys = Object.keys(memory.executionOrders);
      if (keys.length > 1000) {
        const removable = keys
          .map((k) => memory.executionOrders[k])
          .filter((o) => o && !['PENDING', 'SUBMITTED', 'UNKNOWN', 'OPEN'].includes(o.status))
          .sort((a, b) => a.updatedAt - b.updatedAt);
        for (let i = 0; i < Math.min(200, removable.length); i++) {
          delete memory.executionOrders[removable[i].clientOid];
        }
      }
      persistLocal();
      return { ok: true, duplicate: false, order: structuredClone(record) };
    });
  }

  async function updateExecutionOrder(clientOid, patch = {}) {
    await init();
    assertDatabaseAvailable();
    const cid = String(clientOid || '').trim().slice(0, 64);
    if (!cid) return null;
    const now = Number.isFinite(Number(patch.updatedAt)) ? Number(patch.updatedAt) : Date.now();
    const allowedStatuses = ['PENDING', 'SUBMITTED', 'OPEN', 'PARTIAL', 'FILLED', 'CANCELLED', 'REJECTED', 'UNKNOWN'];
    const status = patch.status && allowedStatuses.includes(patch.status) ? patch.status : null;
    const exchangeOrderId = patch.exchangeOrderId !== undefined ? (patch.exchangeOrderId ? String(patch.exchangeOrderId).slice(0, 80) : null) : undefined;
    const filledQty = patch.filledQty !== undefined && Number.isFinite(Number(patch.filledQty)) ? Math.max(0, Number(patch.filledQty)) : undefined;
    const avgPrice = patch.avgPrice !== undefined ? (patch.avgPrice != null && Number.isFinite(Number(patch.avgPrice)) ? Number(patch.avgPrice) : null) : undefined;
    const fee = patch.fee !== undefined && Number.isFinite(Number(patch.fee)) ? Number(patch.fee) : undefined;
    const errorCode = patch.errorCode !== undefined ? (patch.errorCode ? String(patch.errorCode).slice(0, 64) : null) : undefined;
    const errorMessage = patch.errorMessage !== undefined ? (patch.errorMessage ? String(patch.errorMessage).slice(0, 400) : null) : undefined;
    const incRecovery = patch.incrementRecoveryAttempts === true;
    const responseJson = patch.responseJson !== undefined ? patch.responseJson : undefined;

    if (sql) {
      const current = await getExecutionOrder(cid);
      if (!current) return null;
      const next = {
        status: status || current.status,
        exchangeOrderId: exchangeOrderId !== undefined ? exchangeOrderId : current.exchangeOrderId,
        filledQty: filledQty !== undefined ? filledQty : current.filledQty,
        avgPrice: avgPrice !== undefined ? avgPrice : current.avgPrice,
        fee: fee !== undefined ? fee : current.fee,
        errorCode: errorCode !== undefined ? errorCode : current.errorCode,
        errorMessage: errorMessage !== undefined ? errorMessage : current.errorMessage,
        responseJson: responseJson !== undefined ? responseJson : current.responseJson,
        recoveryAttempts: current.recoveryAttempts + (incRecovery ? 1 : 0),
        updatedAt: now,
      };
      const [, rows] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`UPDATE nexo.execution_orders
            SET status = ${next.status},
                exchange_order_id = ${next.exchangeOrderId},
                filled_qty = ${next.filledQty},
                avg_price = ${next.avgPrice},
                fee = ${next.fee},
                error_code = ${next.errorCode},
                error_message = ${next.errorMessage},
                response_json = ${next.responseJson !== null && next.responseJson !== undefined ? JSON.stringify(next.responseJson) : null}::jsonb,
                recovery_attempts = ${next.recoveryAttempts},
                updated_at = ${next.updatedAt}
            WHERE client_oid = ${cid} AND owner_id = ${DEFAULT_OWNER_ID}
            RETURNING *`,
      ]);
      return rows.length ? mapExecutionOrderRow(rows[0]) : null;
    }

    return withMutex(async () => {
      if (!memory.executionOrders || !memory.executionOrders[cid]) return null;
      const cur = memory.executionOrders[cid];
      const next = {
        ...cur,
        ...(status ? { status } : {}),
        ...(exchangeOrderId !== undefined ? { exchangeOrderId } : {}),
        ...(filledQty !== undefined ? { filledQty } : {}),
        ...(avgPrice !== undefined ? { avgPrice } : {}),
        ...(fee !== undefined ? { fee } : {}),
        ...(errorCode !== undefined ? { errorCode } : {}),
        ...(errorMessage !== undefined ? { errorMessage } : {}),
        ...(responseJson !== undefined ? { responseJson } : {}),
        recoveryAttempts: Number(cur.recoveryAttempts || 0) + (incRecovery ? 1 : 0),
        updatedAt: now,
      };
      memory.executionOrders[cid] = next;
      persistLocal();
      return structuredClone(next);
    });
  }

  async function getExecutionOrder(clientOid) {
    await init();
    assertDatabaseAvailable();
    const cid = String(clientOid || '').trim().slice(0, 64);
    if (!cid) return null;
    if (sql) {
      const [, rows] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        sql`SELECT * FROM nexo.execution_orders
            WHERE client_oid = ${cid} AND owner_id = ${DEFAULT_OWNER_ID} LIMIT 1`,
      ]);
      return rows.length ? mapExecutionOrderRow(rows[0]) : null;
    }
    const found = memory.executionOrders?.[cid];
    return found ? structuredClone(found) : null;
  }

  async function listExecutionOrders({ statuses = null, mode = null, limit = 50 } = {}) {
    await init();
    assertDatabaseAvailable();
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const statusList = Array.isArray(statuses) && statuses.length > 0
      ? statuses.map((s) => String(s).toUpperCase())
      : null;
    const modeFilter = mode && ['paper', 'bitget-demo'].includes(mode) ? mode : null;

    if (sql) {
      const [, rows] = await transaction([
        sql`SELECT set_config('app.user_id', ${DEFAULT_OWNER_ID}, true)`,
        statusList && modeFilter
          ? sql`SELECT * FROM nexo.execution_orders
                WHERE owner_id = ${DEFAULT_OWNER_ID}
                  AND status = ANY(${statusList})
                  AND execution_mode = ${modeFilter}
                ORDER BY updated_at DESC LIMIT ${safeLimit}`
          : statusList
            ? sql`SELECT * FROM nexo.execution_orders
                  WHERE owner_id = ${DEFAULT_OWNER_ID}
                    AND status = ANY(${statusList})
                  ORDER BY updated_at DESC LIMIT ${safeLimit}`
            : modeFilter
              ? sql`SELECT * FROM nexo.execution_orders
                    WHERE owner_id = ${DEFAULT_OWNER_ID}
                      AND execution_mode = ${modeFilter}
                    ORDER BY updated_at DESC LIMIT ${safeLimit}`
              : sql`SELECT * FROM nexo.execution_orders
                    WHERE owner_id = ${DEFAULT_OWNER_ID}
                    ORDER BY updated_at DESC LIMIT ${safeLimit}`,
      ]);
      return rows.map(mapExecutionOrderRow);
    }

    return Object.values(memory.executionOrders || {})
      .filter((o) => {
        if (statusList && !statusList.includes(o.status)) return false;
        if (modeFilter && o.executionMode !== modeFilter) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, safeLimit)
      .map((o) => structuredClone(o));
  }

  async function listUnknownOrders({ mode = null, limit = 50 } = {}) {
    return listExecutionOrders({ statuses: ['PENDING', 'SUBMITTED', 'UNKNOWN'], mode, limit });
  }

  // ---------- V6.0.1: Distributed Auth Rate Limiting (Neon-backed) ----------
  async function consumeRateLimit({ key, max = 10, windowMs = 60_000, now = Date.now() } = {}) {
    await init();
    assertDatabaseAvailable();
    const safeKey = String(key || 'global').slice(0, 160);
    const safeMax = Math.max(1, Math.floor(Number(max) || 10));
    const safeWindow = Math.max(1000, Math.floor(Number(windowMs) || 60_000));
    const safeNow = Number.isFinite(Number(now)) ? Math.floor(Number(now)) : Date.now();
    const cutoff = safeNow - safeWindow;

    if (sql) {
      const [, updated, fetched] = await transaction([
        sql`INSERT INTO nexo.auth_rate_limits (bucket_key, hits_json, window_ms, max_hits, updated_at)
            VALUES (${safeKey}, '[]'::jsonb, ${safeWindow}, ${safeMax}, ${safeNow})
            ON CONFLICT (bucket_key) DO NOTHING`,
        sql`UPDATE nexo.auth_rate_limits
            SET hits_json = COALESCE((
                  SELECT jsonb_agg(v ORDER BY v)
                  FROM jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(hits_json) = 'array' THEN hits_json ELSE '[]'::jsonb END
                  ) AS t(v_txt)
                  CROSS JOIN LATERAL (
                    SELECT CASE WHEN v_txt ~ '^[0-9]+$' THEN v_txt::bigint ELSE NULL END AS v
                  ) s
                  WHERE v IS NOT NULL AND v > ${cutoff}
                ), '[]'::jsonb) || jsonb_build_array(${safeNow}::bigint),
                window_ms = ${safeWindow},
                max_hits = ${safeMax},
                updated_at = ${safeNow}
            WHERE bucket_key = ${safeKey}
              AND (
                SELECT count(*)
                FROM jsonb_array_elements_text(
                  CASE WHEN jsonb_typeof(hits_json) = 'array' THEN hits_json ELSE '[]'::jsonb END
                ) AS t(v_txt)
                WHERE v_txt ~ '^[0-9]+$' AND v_txt::bigint > ${cutoff}
              ) < ${safeMax}
            RETURNING hits_json`,
        sql`SELECT hits_json FROM nexo.auth_rate_limits WHERE bucket_key = ${safeKey} LIMIT 1`,
      ]);
      if (updated && updated.length) {
        const hits = Array.isArray(updated[0].hits_json) ? updated[0].hits_json : [];
        return {
          ok: true,
          remaining: Math.max(0, safeMax - hits.length),
          limit: safeMax,
          retryAfterMs: 0,
          retryAfterSec: 0,
          distributed: true,
        };
      }
      const rawHits = fetched && fetched.length && Array.isArray(fetched[0].hits_json)
        ? fetched[0].hits_json.map(Number).filter((ts) => Number.isFinite(ts) && ts > cutoff).sort((a, b) => a - b)
        : [];
      const oldest = rawHits.length ? rawHits[0] : safeNow;
      const retryAfterMs = Math.max(1000, oldest + safeWindow - safeNow);
      return {
        ok: false,
        remaining: 0,
        limit: safeMax,
        retryAfterMs,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
        distributed: true,
      };
    }

    return withMutex(async () => {
      if (!memory.rateLimits || typeof memory.rateLimits !== 'object') {
        memory.rateLimits = {};
      }
      const existing = memory.rateLimits[safeKey];
      const kept = Array.isArray(existing?.hits)
        ? existing.hits.map(Number).filter((ts) => Number.isFinite(ts) && ts > cutoff).sort((a, b) => a - b)
        : [];
      if (kept.length >= safeMax) {
        const oldest = kept[0];
        const retryAfterMs = Math.max(1000, oldest + safeWindow - safeNow);
        memory.rateLimits[safeKey] = { hits: kept, windowMs: safeWindow, maxHits: safeMax, updatedAt: safeNow };
        persistLocal();
        return {
          ok: false,
          remaining: 0,
          limit: safeMax,
          retryAfterMs,
          retryAfterSec: Math.ceil(retryAfterMs / 1000),
          distributed: !inMemory,
        };
      }
      kept.push(safeNow);
      memory.rateLimits[safeKey] = { hits: kept, windowMs: safeWindow, maxHits: safeMax, updatedAt: safeNow };
      // Prune stale buckets if map grows large.
      const rKeys = Object.keys(memory.rateLimits);
      if (rKeys.length > 2000) {
        for (const rk of rKeys) {
          const item = memory.rateLimits[rk];
          if (!item || safeNow - Number(item.updatedAt || 0) > Math.max(safeWindow, Number(item.windowMs || 0)) * 2) {
            delete memory.rateLimits[rk];
          }
        }
      }
      persistLocal();
      return {
        ok: true,
        remaining: Math.max(0, safeMax - kept.length),
        limit: safeMax,
        retryAfterMs: 0,
        retryAfterSec: 0,
        distributed: !inMemory,
      };
    });
  }

  // ---------- V10.0.0: Read-Only Database Schema Readiness Check ----------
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
  const MIGRATION_FILE = 'neon/005_v621_consolidated_idempotent.sql';

  async function checkSchemaReadiness({ force = false } = {}) {
    await init();
    const checkedAt = Date.now();
    if (!sql) {
      if (backend === 'neon-postgres' && !connected) {
        return {
          ready: false,
          status: 'unavailable',
          backend,
          missingTables: [],
          missingColumns: [],
          rlsIssues: [],
          requiredMigration: MIGRATION_FILE,
          checkedAt,
        };
      }
      return {
        ready: true,
        status: 'ready',
        backend,
        missingTables: [],
        missingColumns: [],
        rlsIssues: [],
        requiredMigration: null,
        checkedAt,
      };
    }

    if (!force && schemaCache) {
      const ttl = schemaCache.ready ? 60_000 : 10_000;
      if (checkedAt - schemaCache.checkedAt < ttl) {
        return schemaCache;
      }
    }

    try {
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

      const ready = missingTables.length === 0 && missingColumns.length === 0 && rlsIssues.length === 0;
      const result = {
        ready,
        status: ready ? 'ready' : 'schema_missing',
        backend,
        missingTables,
        missingColumns,
        rlsIssues,
        requiredMigration: MIGRATION_FILE,
        checkedAt,
      };
      schemaCache = result;
      return result;
    } catch {
      const result = {
        ready: false,
        status: 'unavailable',
        backend,
        missingTables: [],
        missingColumns: [],
        rlsIssues: [],
        requiredMigration: MIGRATION_FILE,
        checkedAt,
      };
      schemaCache = result;
      return result;
    }
  }

  return {
    init,
    getInfo,
    checkSchemaReadiness,
    getAuthConfig,
    claimAuthConfig,
    createSession,
    getSessionByTokenHash,
    getSessionById,
    listSessions,
    touchSession,
    revokeSessionById,
    revokeSessionByTokenHash,
    getWorkspace,
    getModeControl,
    acquireModeOperation,
    releaseModeOperation,
    inModeOperation,
    commitModeProfile,
    getModeSnapshot,
    saveWorkspace,
    importLegacyWorkspace,
    getBotLock,
    applyBotAction,
    acquireExecutionLock,
    releaseExecutionLock,
    commitBotTickAtomic,
    reserveExecutionOrder,
    updateExecutionOrder,
    getExecutionOrder,
    listExecutionOrders,
    listUnknownOrders,
    consumeRateLimit,
    appendLog,
    listLogs,
  };
}
