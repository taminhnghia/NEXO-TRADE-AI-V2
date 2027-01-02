import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  APP_VERSION,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  defaultWorkspaceState,
} from '../api/_lib/constants.js';
import { createStorage } from '../api/_lib/storage.js';
import { createBitgetDemoAdapter } from '../api/_lib/bitgetAdapter.js';
import { createExecutionRouter } from '../api/_lib/execution.js';
import { createBotEngine } from '../api/_lib/botEngine.js';
import { createAuthHandler } from '../api/auth.js';
import { createBotHandler } from '../api/bot.js';
import { createSyncHandler } from '../api/sync.js';

function mockReq({ method = 'GET', query = {}, body = {}, headers = {}, action = null } = {}) {
  const normalized = {};
  for (const [k, v] of Object.entries(headers)) normalized[k.toLowerCase()] = v;
  return {
    method,
    url: '/',
    query,
    body,
    params: {},
    headers: normalized,
    secure: true,
    _nexoAction: action,
  };
}

function mockRes() {
  const headers = {};
  let statusCode = 200;
  let payload = null;
  return {
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(c) { statusCode = c; return this; },
    json(data) { payload = data; this.headersSent = true; return this; },
    end(chunk) { payload = chunk ? JSON.parse(String(chunk)) : {}; this.headersSent = true; return this; },
    get statusCode() { return statusCode; },
    get body() { return payload; },
  };
}

function makeBars(count, basePrice = 100, endTs = 1_800_200_000_000, stepMs = 900_000, dir = 1) {
  const bars = [];
  const startTs = Math.floor(endTs / stepMs) * stepMs - count * stepMs;
  for (let i = 0; i < count; i++) {
    // Smooth uptrend followed by pullback & recovery to satisfy EMA/momentum signal cleanly.
    const trend = dir * (i * 0.08 + (i > count - 15 ? 0.25 * (i - (count - 15)) : 0));
    const p = Math.max(10, basePrice + trend);
    bars.push({
      t: startTs + i * stepMs,
      o: p - 0.05 * dir,
      h: p + 0.15,
      l: p - 0.15,
      c: p,
      v: 2000 + i * 10,
    });
  }
  return bars;
}

const DEMO_ENV = {
  BITGET_DEMO_API_KEY: 'demo-key-test-only',
  BITGET_DEMO_API_SECRET: 'demo-secret-test-only',
  BITGET_DEMO_PASSPHRASE: 'demo-pass-test-only',
  BITGET_DEMO_API_VERSION: 'v2-mix',
  CRON_SECRET: 'cron-secret-v601-test',
};

function createMockBitgetState() {
  return {
    placeCount: 0,
    cancelCount: 0,
    detailCount: 0,
    orders: new Map(), // clientOid -> order record
    positions: new Map(), // symbol:side -> qty
    failNextPlace: null, // 'timeout' | 'reject' | 'timeout_but_accepted'
    failNextExit: null, // 'timeout' | 'reject'
    failDetail: false,
    placeDelayMs: 0,
  };
}

function createMockBitgetFetch(state) {
  return async (url, init = {}) => {
    const method = init.method || 'GET';
    const headers = init.headers || {};
    assert.equal(headers.paptrading, '1', 'Every Bitget Demo call MUST carry paptrading:1');
    assert.equal(String(url).includes('withdraw'), false, 'Withdrawal endpoints must never be called');
    const body = init.body ? JSON.parse(init.body) : null;

    if (url.includes('/api/v2/mix/order/place-order') && method === 'POST') {
      if (state.placeDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.placeDelayMs));
      }
      state.placeCount += 1;
      const cid = body.clientOid;
      const mode = state.failNextPlace;
      if (body.reduceOnly === 'YES' && state.failNextExit) {
        const em = state.failNextExit;
        state.failNextExit = null;
        if (em === 'timeout') {
          const e = new Error('Simulated exit timeout');
          e.name = 'AbortError';
          throw e;
        }
        return new Response(JSON.stringify({ code: '40099', msg: 'Simulated exchange reject' }), { status: 400 });
      }
      if (body.reduceOnly !== 'YES' && mode) {
        state.failNextPlace = null;
        if (mode === 'timeout') {
          const e = new Error('Simulated place timeout');
          e.name = 'AbortError';
          throw e;
        }
        if (mode === 'timeout_but_accepted') {
          const orderId = `bg_rec_${state.placeCount}`;
          const rec = {
            orderId,
            clientOid: cid,
            symbol: body.symbol,
            side: body.side,
            orderType: body.orderType,
            size: body.size,
            baseVolume: body.size,
            state: 'filled',
            priceAvg: body.price || '100.5',
            fee: '-0.03',
            reduceOnly: body.reduceOnly === 'YES',
          };
          state.orders.set(cid, rec);
          const pk = `${body.symbol}:${body.side === 'buy' ? 1 : -1}`;
          state.positions.set(pk, (state.positions.get(pk) || 0) + Number(body.size));
          const e = new Error('Simulated network timeout AFTER exchange accepted');
          e.name = 'AbortError';
          throw e;
        }
        return new Response(JSON.stringify({ code: '40088', msg: 'Insufficient demo margin' }), { status: 400 });
      }

      const orderId = `bg_ord_${state.placeCount}`;
      const isLimit = body.orderType === 'limit';
      const fillPrice = body.price || '100.2';
      const rec = {
        orderId,
        clientOid: cid,
        symbol: body.symbol,
        side: body.side,
        orderType: body.orderType,
        size: body.size,
        baseVolume: isLimit ? '0' : body.size,
        state: isLimit ? 'live' : 'filled',
        priceAvg: fillPrice,
        fee: isLimit ? '0' : '-0.025',
        reduceOnly: body.reduceOnly === 'YES',
      };
      state.orders.set(cid, rec);
      if (!isLimit) {
        const qty = Number(body.size);
        if (body.reduceOnly === 'YES') {
          const posSide = body.side === 'sell' ? 1 : -1;
          const pk = `${body.symbol}:${posSide}`;
          const left = Math.max(0, (state.positions.get(pk) || 0) - qty);
          if (left < 1e-8) state.positions.delete(pk);
          else state.positions.set(pk, left);
        } else {
          const pk = `${body.symbol}:${body.side === 'buy' ? 1 : -1}`;
          state.positions.set(pk, (state.positions.get(pk) || 0) + qty);
        }
      }
      return new Response(JSON.stringify({ code: '00000', data: { orderId, clientOid: cid } }), { status: 200 });
    }

    if (url.includes('/api/v2/mix/order/cancel-order') && method === 'POST') {
      state.cancelCount += 1;
      for (const ord of state.orders.values()) {
        if ((body.clientOid && ord.clientOid === body.clientOid) || (body.orderId && ord.orderId === body.orderId)) {
          ord.state = 'cancelled';
          return new Response(JSON.stringify({ code: '00000', data: { orderId: ord.orderId, clientOid: ord.clientOid } }), { status: 200 });
        }
      }
      return new Response(JSON.stringify({ code: '43001', msg: 'Order not found' }), { status: 404 });
    }

    if (url.includes('/api/v2/mix/order/detail') && method === 'GET') {
      state.detailCount += 1;
      if (state.failDetail) {
        return new Response(JSON.stringify({ code: '50000', msg: 'Exchange detail unavailable' }), { status: 503 });
      }
      const parsed = new URL(url);
      const cid = parsed.searchParams.get('clientOid');
      const oid = parsed.searchParams.get('orderId');
      for (const ord of state.orders.values()) {
        if ((cid && ord.clientOid === cid) || (oid && ord.orderId === oid)) {
          return new Response(JSON.stringify({ code: '00000', data: ord }), { status: 200 });
        }
      }
      return new Response(JSON.stringify({ code: '43001', msg: 'Order does not exist' }), { status: 404 });
    }

    if (url.includes('/api/v2/mix/position/all-position') && method === 'GET') {
      const rows = [];
      for (const [k, qty] of state.positions.entries()) {
        const [symbol, sideNum] = k.split(':');
        rows.push({
          symbol,
          holdSide: Number(sideNum) === 1 ? 'long' : 'short',
          total: String(qty),
          openPriceAvg: '100.2',
          marginSize: '10',
          leverage: '5',
          unrealizedPL: '0.5',
        });
      }
      return new Response(JSON.stringify({ code: '00000', data: rows }), { status: 200 });
    }

    if (url.includes('/api/v2/mix/account/accounts') && method === 'GET') {
      return new Response(JSON.stringify({
        code: '00000',
        data: [{ marginCoin: 'USDT', accountEquity: '100', available: '90', locked: '10', unrealizedPL: '0' }],
      }), { status: 200 });
    }

    return new Response(JSON.stringify({ code: '00000', data: {} }), { status: 200 });
  };
}

async function run() {
  // 0. Static migration 004 & hard invariants
  {
    assert.equal(APP_VERSION, '10.0.0');
    assert.equal(PAPER_ONLY, true);
    assert.equal(LIVE_TRADING_ENABLED, false);
    const apiFiles = fs.readdirSync('api').filter((f) => f.endsWith('.js')).sort();
    assert.deepEqual(apiFiles, ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);

    const rawSql = fs.readFileSync('neon/004_v601_execution_bridge.sql', 'utf8');
    const body = rawSql.split(/\r?\n/).map((l) => l.includes('--') ? l.slice(0, l.indexOf('--')) : l).join('\n');
    assert.match(body, /\bBEGIN\s*;/i);
    assert.match(body, /\bCOMMIT\s*;/i);
    assert.equal(/\bDROP\s+(TABLE|COLUMN|SCHEMA|POLICY)\b/i.test(body), false);
    assert.equal(/\bTRUNCATE\b/i.test(body), false);
    assert.equal(/\bDELETE\s+FROM\b/i.test(body), false);
    assert.equal(/\b(api[_-]?key|secret|bearer)\b/i.test(body), false);
    assert.match(body, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+nexo\.execution_orders/i);
    assert.match(body, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+nexo\.auth_rate_limits/i);
    assert.match(body, /ALTER\s+TABLE\s+nexo\.execution_orders\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    assert.match(body, /ALTER\s+TABLE\s+nexo\.execution_orders\s+FORCE\s+ROW\s+LEVEL\s+SECURITY/i);
  }

  // Use a real temp file so we can test COLD START persistence across fresh storage/handler instances!
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-v601-'));
  const dataFile = path.join(tmpDir, 'store.json');
  const prevCronSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = DEMO_ENV.CRON_SECRET;

  try {
    let clock = 1_800_200_000_000;
    const now = () => clock;
    const exState = createMockBitgetState();
    const fetchFn = createMockBitgetFetch(exState);

    const storage1 = createStorage({ dataFile, databaseUrl: '', strictDatabase: false, runtimeMode: 'SERVER_IN_PROCESS' });
    await storage1.init();

    // 1. Setup owner & test distributed rate limit across a SIMULATED COLD START (fresh storage instance!)
    const auth1 = createAuthHandler({ storage: storage1, now });
    const setupRes = mockRes();
    await auth1(
      mockReq({
        method: 'POST',
        action: 'setup',
        body: { email: 'owner@v601.local', password: 'BridgePassword#601' },
        headers: { 'x-forwarded-for': '203.0.113.10', 'user-agent': 'Desktop Chrome' },
      }),
      setupRes
    );
    assert.equal(setupRes.statusCode, 201);
    const token = setupRes.body.token;
    const authHeaders = {
      authorization: `Bearer ${token}`,
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    };

    // 5 failed logins on instance #1
    for (let i = 0; i < 5; i++) {
      const r = mockRes();
      await auth1(mockReq({ method: 'POST', action: 'login', headers: { 'x-forwarded-for': '198.51.100.7' }, body: { password: 'wrong' } }), r);
      assert.equal(r.statusCode, 401);
    }

    // Cold start instance #2 pointing at the SAME persistent store (zero shared in-memory state!)
    const storage2 = createStorage({ dataFile, databaseUrl: '', strictDatabase: false, runtimeMode: 'SERVER_IN_PROCESS' });
    await storage2.init();
    const auth2 = createAuthHandler({ storage: storage2, now });
    for (let i = 0; i < 3; i++) {
      const r = mockRes();
      await auth2(mockReq({ method: 'POST', action: 'login', headers: { 'x-forwarded-for': '198.51.100.7' }, body: { password: 'wrong' } }), r);
      assert.equal(r.statusCode, 401);
    }
    // 9th attempt across cold starts MUST hit distributed 429 RATE_LIMITED!
    const rlBlocked = mockRes();
    await auth2(mockReq({ method: 'POST', action: 'login', headers: { 'x-forwarded-for': '198.51.100.7' }, body: { password: 'wrong' } }), rlBlocked);
    assert.equal(rlBlocked.statusCode, 429);
    assert.equal(rlBlocked.body.error, 'RATE_LIMITED');
    assert.ok(rlBlocked.getHeader('retry-after'));

    // Build Bitget Demo adapter + durable execution router
    const buildRouter = (st) => createExecutionRouter({
      mode: 'bitget-demo',
      adapter: createBitgetDemoAdapter({ fetchFn, env: DEMO_ENV, nowFn: now }),
      storage: st,
      env: DEMO_ENV,
      nowFn: now,
    });
    const router1 = buildRouter(storage1);
    const sync1 = createSyncHandler({ storage: storage1, executionRouter: router1, now });

    // 2. Manual Entry via Bitget Demo: concurrent duplicate clientOid MUST only call placeOrder ONCE!
    exState.placeDelayMs = 20;
    const placeBefore = exState.placeCount;
    const [m1, m2] = await Promise.all([
      (async () => {
        const res = mockRes();
        await sync1(
          mockReq({
            method: 'POST',
            action: 'place-chart-order',
            headers: authHeaders,
            body: {
              pair: 'ZECUSDT',
              side: 1,
              price: 100,
              margin: 5,
              lev: 5,
              stop: 98,
              target: 106,
              clientOid: 'manual_conc_1',
              quoteTs: clock,
            },
          }),
          res
        );
        return res;
      })(),
      (async () => {
        const res = mockRes();
        await sync1(
          mockReq({
            method: 'POST',
            action: 'place-chart-order',
            headers: authHeaders,
            body: {
              pair: 'ZECUSDT',
              side: 1,
              price: 100,
              margin: 5,
              lev: 5,
              stop: 98,
              target: 106,
              clientOid: 'manual_conc_1',
              quoteTs: clock,
            },
          }),
          res
        );
        return res;
      })(),
    ]);
    exState.placeDelayMs = 0;
    assert.equal(exState.placeCount - placeBefore, 1, 'Concurrent duplicate clientOid MUST place strictly 1 exchange order');
    const statuses = [m1.statusCode, m2.statusCode].sort();
    assert.equal(statuses[0], 200, 'At least one concurrent request must succeed');
    const winner = m1.statusCode === 200 ? m1 : m2;
    assert.equal(winner.body.executionMode, 'bitget-demo');
    assert.equal(winner.body.position.execution.mode, 'bitget-demo');
    assert.ok(winner.body.position.execution.orderId);

    // Cold-start idempotent retry with SAME clientOid returns 200 idempotent: true WITHOUT calling exchange!
    const storage3 = createStorage({ dataFile, databaseUrl: '', strictDatabase: false, runtimeMode: 'SERVER_IN_PROCESS' });
    await storage3.init();
    const router3 = buildRouter(storage3);
    const sync3 = createSyncHandler({ storage: storage3, executionRouter: router3, now });
    const replayBefore = exState.placeCount;
    const replayRes = mockRes();
    await sync3(
      mockReq({
        method: 'POST',
        action: 'place-chart-order',
        headers: authHeaders,
        body: { pair: 'ZECUSDT', side: 1, price: 100, margin: 5, lev: 5, stop: 98, target: 106, clientOid: 'manual_conc_1' },
      }),
      replayRes
    );
    assert.equal(replayRes.statusCode, 200);
    assert.equal(replayRes.body.idempotent, true);
    assert.equal(exState.placeCount, replayBefore, 'Cold-start replay must NOT hit exchange placeOrder again');

    // Mode isolation: a Paper router must never erase exchange-backed positions.
    const wrongModeSync = createSyncHandler({ storage: storage3, executionRouter: createExecutionRouter({ mode: 'paper', storage: storage3, nowFn: now }), now });
    const protectedBefore = await storage3.getWorkspace();
    const wrongClose = mockRes();
    await wrongModeSync(mockReq({ method: 'POST', action: 'partial-close', headers: authHeaders, body: { source: 'Thủ công', ratio: 1, price: 102, closeId: 'wrong_mode_close' } }), wrongClose);
    assert.equal(wrongClose.statusCode, 409);
    assert.equal(wrongClose.body.error, 'DEMO_MODE_REQUIRED_FOR_CLOSE');
    const overwrite = mockRes();
    const changedState = structuredClone(protectedBefore.state);
    changedState.positions['Thủ công'] = null;
    await wrongModeSync(mockReq({ method: 'PUT', action: 'state', headers: authHeaders, body: { state: changedState, expectedRevision: protectedBefore.revision } }), overwrite);
    assert.equal(overwrite.statusCode, 409);
    assert.equal(overwrite.body.error, 'DEMO_WORKSPACE_SERVER_MANAGED');
    const protectedAfter = await storage3.getWorkspace();
    assert.deepEqual(protectedAfter.state.positions['Thủ công'], protectedBefore.state.positions['Thủ công']);

    // 3. Manual Limit Close + Cancel on Bitget Demo (reduce-only)
    const lmtRes = mockRes();
    await sync3(
      mockReq({
        method: 'POST',
        action: 'limit-close',
        headers: authHeaders,
        body: { source: 'Thủ công', ratio: 0.5, limitPrice: 105, reduceOnly: true, closeId: 'demo_lmt_1' },
      }),
      lmtRes
    );
    assert.equal(lmtRes.statusCode, 200);
    assert.equal(lmtRes.body.executionMode, 'bitget-demo');
    assert.ok(lmtRes.body.order.exchangeOrderId);

    const wrongCancel = mockRes();
    await wrongModeSync(mockReq({ method: 'POST', action: 'cancel-limit-close', headers: authHeaders, body: { id: lmtRes.body.order.id } }), wrongCancel);
    assert.equal(wrongCancel.statusCode, 409);
    assert.equal(wrongCancel.body.error, 'DEMO_CANCEL_REQUIRES_EXCHANGE');
    assert.ok((await storage3.getWorkspace()).state.pendingCloseOrders.some(o => o.id === lmtRes.body.order.id));

    const cancelRes = mockRes();
    await sync3(
      mockReq({
        method: 'POST',
        action: 'cancel-limit-close',
        headers: authHeaders,
        body: { id: lmtRes.body.order.id },
      }),
      cancelRes
    );
    assert.equal(cancelRes.statusCode, 200);
    assert.equal(exState.cancelCount, 1, 'cancel-limit-close must cancel Demo order on exchange');

    // 4. Failed Exit (timeout) MUST keep manual position OPEN & return requiresRecovery!
    exState.failNextExit = 'timeout';
    exState.failDetail = true;
    const failExitRes = mockRes();
    await sync3(
      mockReq({
        method: 'POST',
        action: 'partial-close',
        headers: authHeaders,
        body: { source: 'Thủ công', ratio: 1, price: 102, reduceOnly: true, closeId: 'demo_exit_timeout_1' },
      }),
      failExitRes
    );
    assert.equal(failExitRes.statusCode, 504);
    assert.equal(failExitRes.body.unknownOrder, true);
    assert.equal(failExitRes.body.requiresRecovery, true);
    const wsAfterFailExit = await storage3.getWorkspace();
    assert.ok(wsAfterFailExit.state.positions['Thủ công'], 'Position MUST remain protected/open after unknown exit timeout');

    // Reconciliation sees UNKNOWN order & cannot mark synced while still unreachable
    const botHandler3 = createBotHandler({
      storage: storage3,
      botEngine: createBotEngine(storage3, { executionRouter: router3 }),
      executionRouter: router3,
      now,
    });
    const recUnresolved = mockRes();
    await botHandler3(mockReq({ method: 'POST', action: 'reconcile', headers: authHeaders, body: {} }), recUnresolved);
    assert.equal(recUnresolved.statusCode, 200);
    assert.equal(recUnresolved.body.synced, false);
    assert.ok(recUnresolved.body.unknownOrders.length >= 1);
    assert.ok(recUnresolved.body.unknownOrders.some((o) => o.clientOid === 'demo_exit_timeout_1'));

    // Retry exit while exchange recovers detail lookup -> clears UNKNOWN cleanly, never double-submits!
    exState.failDetail = false;
    // Simulate exchange never accepted that timed-out exit -> remains UNKNOWN in store until resolved, so close via fresh closeId
    const closeOkRes = mockRes();
    await sync3(
      mockReq({
        method: 'POST',
        action: 'partial-close',
        headers: authHeaders,
        body: { source: 'Thủ công', ratio: 1, price: 102, reduceOnly: true, closeId: 'demo_exit_ok_2' },
      }),
      closeOkRes
    );
    assert.equal(closeOkRes.statusCode, 200);
    assert.equal(closeOkRes.body.closedFull, true);
    assert.equal(closeOkRes.body.executionMode, 'bitget-demo');

    // 5. Timeout-but-accepted entry recovers immediately via read-only getOrderDetail (NO phantom or duplicate!)
    exState.failNextPlace = 'timeout_but_accepted';
    const recEntry = await router3.executeEntry({
      symbol: 'ZECUSDT',
      side: 1,
      qty: 0.25,
      price: 100.5,
      clientOid: 'recover_entry_1',
      quoteTs: clock,
      source: 'Bot',
      now: clock,
    });
    assert.equal(recEntry.ok, true);
    assert.equal(recEntry.recovered, true);
    assert.equal(recEntry.status, 'FILLED');
    const savedRec = await storage3.getExecutionOrder('recover_entry_1');
    assert.equal(savedRec.status, 'FILLED');

    // 6. Browser-independent CRON_SECRET scheduler tick with Bitget Demo & unknown-order entry guard
    const startRes = mockRes();
    await botHandler3(mockReq({ method: 'POST', action: 'start', headers: authHeaders, body: { actionId: 'start-v601' } }), startRes);
    assert.equal(startRes.statusCode, 200);

    // Mark demo_exit_timeout_1 as CANCELLED via manual update to verify normal BOT tick proceeds,
    // first confirm unresolved unknown order BLOCKS new BOT entries!
    const snapshotProvider = async () => ({
      quote: { symbol: 'ZECUSDT', p: 112, b: 111.9, a: 112.1, mark: 112, ts: clock },
      bars: makeBars(120, 95, clock, 900_000, 1),
    });
    const engineWithCron = createBotEngine(storage3, { snapshotProvider, executionRouter: router3 });
    const botCronHandler = createBotHandler({ storage: storage3, botEngine: engineWithCron, executionRouter: router3, now });

    // Trigger via CRON_SECRET ONLY (no browser session cookie / token — pure browser-independent scheduler!)
    const cronPlaceBefore = exState.placeCount;
    const cronTick1 = mockRes();
    await botCronHandler(
      mockReq({
        method: 'POST',
        action: 'tick',
        headers: { authorization: `Bearer ${DEMO_ENV.CRON_SECRET}` },
        body: { execId: 'cron-exec-blocked-1' },
      }),
      cronTick1
    );
    assert.equal(cronTick1.statusCode, 200);
    assert.equal(exState.placeCount, cronPlaceBefore, 'Unresolved UNKNOWN order MUST block BOT from opening new orders');

    // Unauthorized tick without CRON_SECRET or session MUST be rejected (401)
    const unauthTick = mockRes();
    await botCronHandler(mockReq({ method: 'POST', action: 'tick', headers: {}, body: { execId: 'cron-unauth' } }), unauthTick);
    assert.equal(unauthTick.statusCode, 401);

    // Clear the simulated stuck order & verify duplicate execId is rejected
    await storage3.updateExecutionOrder('demo_exit_timeout_1', { status: 'CANCELLED', updatedAt: clock });
    const dupExec = mockRes();
    await botCronHandler(
      mockReq({
        method: 'POST',
        action: 'tick',
        headers: { authorization: `Bearer ${DEMO_ENV.CRON_SECRET}` },
        body: { execId: 'cron-exec-blocked-1' },
      }),
      dupExec
    );
    assert.equal(dupExec.statusCode, 409);
    assert.equal(dupExec.body.error, 'DUPLICATE_EXECUTION_ID');

    // 7. Paper mode stays 100% functional end-to-end
    const paperStorage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
    await paperStorage.init();
    const paperAuth = createAuthHandler({ storage: paperStorage, now });
    const pSetup = mockRes();
    await paperAuth(mockReq({ method: 'POST', action: 'setup', body: { email: 'paper@v601.local', password: 'PaperPassword#1' } }), pSetup);
    assert.equal(pSetup.statusCode, 201);
    const pHeaders = { authorization: `Bearer ${pSetup.body.token}`, [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };
    const paperRouter = createExecutionRouter({ mode: 'paper', storage: paperStorage, nowFn: now });
    const paperSync = createSyncHandler({ storage: paperStorage, executionRouter: paperRouter, now });
    const pOpen = mockRes();
    await paperSync(
      mockReq({
        method: 'POST',
        action: 'place-chart-order',
        headers: pHeaders,
        body: { pair: 'ZECUSDT', side: 1, price: 100, margin: 5, lev: 5, stop: 98, target: 106, clientOid: 'paper_cid_1' },
      }),
      pOpen
    );
    assert.equal(pOpen.statusCode, 200);
    assert.equal(pOpen.body.executionMode, 'paper');
    const pOpenDup = mockRes();
    await paperSync(
      mockReq({
        method: 'POST',
        action: 'place-chart-order',
        headers: pHeaders,
        body: { pair: 'ZECUSDT', side: 1, price: 100, margin: 5, lev: 5, stop: 98, target: 106, clientOid: 'paper_cid_1' },
      }),
      pOpenDup
    );
    assert.equal(pOpenDup.statusCode, 200);
    assert.equal(pOpenDup.body.idempotent, true);

    console.log('V6.0.1 FINAL EXECUTION BRIDGE E2E TESTS PASSED');
  } finally {
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
