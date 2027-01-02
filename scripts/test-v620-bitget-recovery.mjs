import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  APP_VERSION,
  AUTH_MAX_AGE_MS,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  defaultWorkspaceState,
  diagnoseCapitalProtectionLock,
} from '../api/_lib/constants.js';
import {
  computeMinDemoOrderQty,
  createBitgetDemoAdapter,
  createLiveAdapter,
  normalizeBitgetClientOid,
  reconcileExchangeState,
  validateDemoOrderSpec,
} from '../api/_lib/bitgetAdapter.js';
import { createExecutionRouter } from '../api/_lib/execution.js';
import { createStorage } from '../api/_lib/storage.js';
import { createBotEngine } from '../api/_lib/botEngine.js';
import { createAuthHandler } from '../api/auth.js';
import { createBotHandler } from '../api/bot.js';

function mockReq({ method = 'GET', url = '/', query = {}, body = {}, headers = {}, action = null } = {}) {
  const normalized = {};
  for (const [k, v] of Object.entries(headers)) normalized[k.toLowerCase()] = v;
  return { method, url, query, body, params: {}, headers: normalized, secure: true, _nexoAction: action };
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
  };
}

function mockResponse(data, code = '00000', msg = 'success', status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ code, msg, data }),
  };
}

async function run() {
  // 0. Hard V10.0.0 invariants
  assert.equal(APP_VERSION, '10.0.0');
  assert.equal(PAPER_ONLY, true);
  assert.equal(LIVE_TRADING_ENABLED, false);
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(pkg.version, '10.0.0');
  assert.equal(Object.keys(pkg.dependencies).length, 1);
  assert.deepEqual(fs.readdirSync('api').filter((f) => f.endsWith('.js')).sort(), ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);

  // 1. V3 UTA clientOid 32-char deterministic normalization
  const longCid = 'nbe_1800000000000_1800000900000_LONG_EXTRA_SEGMENT_1234567890';
  const norm1 = normalizeBitgetClientOid(longCid);
  const norm2 = normalizeBitgetClientOid(longCid);
  assert.equal(norm1, norm2, 'Normalized clientOid must be deterministic');
  assert.ok(norm1.length <= 32 && /^[0-9A-Za-z_:\-+]+$/.test(norm1), 'Must satisfy Bitget V3 UTA clientOid regex');

  // 2. Live adapter remains hard locked
  const live = createLiveAdapter();
  await assert.rejects(() => live.runDiagnostics({ symbol: 'ZECUSDT' }), { code: 'LIVE_TRADING_DISABLED' });
  await assert.rejects(() => live.placeOrder({ symbol: 'ZECUSDT', side: 'buy', qty: 1 }), { code: 'LIVE_TRADING_DISABLED' });

  // 3. Mocked Bitget Demo UTA v3 auto-detection + read-only connectivity diagnostics + zero secret leakage
  const fakeEnv = {
    EXECUTION_MODE: 'bitget-demo',
    BITGET_DEMO_API_KEY: 'demo_key_secret_token_do_not_leak',
    BITGET_DEMO_API_SECRET: 'demo_hmac_secret_do_not_leak',
    BITGET_DEMO_PASSPHRASE: 'demo_passphrase_do_not_leak',
    BITGET_DEMO_API_VERSION: 'auto',
  };
  const calls = [];
  const utaFetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    assert.equal(opts.headers.paptrading, '1', 'Every Bitget Demo call must send paptrading: 1');
    if (url.includes('/api/v3/account/settings')) {
      return mockResponse({ accountMode: 'hybrid', assetMode: 'multi_assets', accountLevel: 'advanced', holdMode: 'one_way_mode' });
    }
    if (url.includes('/api/v3/account/assets')) {
      return mockResponse({
        accountEquity: '5000.25',
        usdtEquity: '5000.25',
        effEquity: '4990.00',
        usdtUnrealisedPnl: '12.50',
        assets: [{ coin: 'USDT', equity: '5000.25', available: '4850.00', locked: '150.25', bonus: '0', debt: '0' }],
      });
    }
    if (url.includes('/api/v3/position/current-position')) {
      return mockResponse({
        list: [{ symbol: 'ZECUSDT', posSide: 'long', total: '0.5', avgPrice: '40.0', positionBalance: '4.0', leverage: '5', unrealisedPnl: '1.25' }],
      });
    }
    if (url.includes('/api/v3/trade/unfilled-orders')) {
      return mockResponse({
        list: [
          { orderId: 'dup-1', clientOid: 'c_dup', symbol: 'ZECUSDT', side: 'buy', orderType: 'limit', qty: '0.1', price: '39.0', reduceOnly: 'no', orderStatus: 'live' },
          { orderId: 'dup-2', clientOid: 'c_dup', symbol: 'ZECUSDT', side: 'buy', orderType: 'limit', qty: '0.1', price: '39.0', reduceOnly: 'no', orderStatus: 'live' },
        ],
      });
    }
    if (url.includes('/api/v3/market/instruments')) {
      return mockResponse([
        { symbol: 'ZECUSDT', baseCoin: 'ZEC', quoteCoin: 'USDT', symbolStatus: 'normal', minTradeNum: '0.1', maxTradeNum: '500', tradeNumScale: '1', priceScale: '2', minTradeAmount: '5', minLeverage: '1', maxLeverage: '20', fundingInterval: 8 },
      ]);
    }
    if (url.includes('/api/v3/trade/fills')) {
      return mockResponse({
        list: [
          { execId: 't1', orderId: 'o1', symbol: 'ZECUSDT', side: 'buy', fillQty: '0.5', fillPrice: '40', fee: '0.012', funding: '-0.002', profit: '0.4' },
        ],
      });
    }
    if (url.includes('/api/v3/trade/place-order')) {
      const b = JSON.parse(opts.body);
      assert.equal(b.category, 'USDT-FUTURES');
      assert.ok(typeof b.qty === 'string', 'V3 UTA uses qty');
      assert.ok(b.clientOid.length <= 32, 'V3 UTA clientOid <= 32 chars');
      return mockResponse({ orderId: b.reduceOnly === 'yes' ? 'close_999' : 'entry_888', clientOid: b.clientOid });
    }
    if (url.includes('/api/v3/trade/order-info')) {
      return mockResponse({ orderId: 'entry_888', clientOid: 'test', orderStatus: 'filled', qty: '0.2', cumExecQty: '0.2', avgPrice: '40.5', fee: '0.005' });
    }
    return mockResponse({});
  };

  const utaAdapter = createBitgetDemoAdapter({ fetchFn: utaFetch, env: fakeEnv, nowFn: () => 1_900_000_000_000 });
  const diag = await utaAdapter.runDiagnostics({ symbol: 'ZECUSDT' });
  assert.equal(diag.connected, true);
  assert.equal(diag.accountType, 'UTA');
  assert.equal(diag.apiVersion, 'v3-uta');
  assert.equal(diag.checks.balance.data.equity, 5000.25);
  assert.equal(diag.checks.instrument.data.minTradeNum, 0.1);
  assert.equal(diag.checks.permissions.withdrawalAllowed, false);
  const diagJson = JSON.stringify(diag);
  assert.ok(!diagJson.includes(fakeEnv.BITGET_DEMO_API_KEY));
  assert.ok(!diagJson.includes(fakeEnv.BITGET_DEMO_API_SECRET));
  assert.ok(!diagJson.includes(fakeEnv.BITGET_DEMO_PASSPHRASE));

  // 4. Classic V2 Mix fallback when V3 endpoint is unsupported (non-auth error)
  const v2Adapter = createBitgetDemoAdapter({
    env: fakeEnv,
    fetchFn: async (url) => {
      if (url.includes('/api/v3/account/settings')) return mockResponse(null, '40404', 'Endpoint not available for classic account', 404);
      if (url.includes('/api/v2/mix/account/accounts')) return mockResponse([{ marginCoin: 'USDT', accountEquity: '3000', available: '2950', locked: '50', unrealizedPL: '0' }]);
      if (url.includes('/api/v2/mix/position/all-position')) return mockResponse([]);
      if (url.includes('/api/v2/mix/order/orders-pending')) return mockResponse({ entrustedList: [] });
      if (url.includes('/api/v2/mix/market/contracts')) return mockResponse([{ symbol: 'ZECUSDT', minTradeNum: '0.1', volumePlace: '1', pricePlace: '2', minTradeUSDT: '5', minLever: '1', maxLever: '20' }]);
      return mockResponse({});
    },
  });
  const v2Diag = await v2Adapter.runDiagnostics({ symbol: 'ZECUSDT' });
  assert.equal(v2Diag.connected, true);
  assert.equal(v2Diag.accountType, 'CLASSIC');
  assert.equal(v2Diag.apiVersion, 'v2-mix');

  // 5. Auth error must fail closed (never fake connected, never fall back blindly to V2)
  let v2CalledOnAuthErr = false;
  const authErrAdapter = createBitgetDemoAdapter({
    env: fakeEnv,
    fetchFn: async (url) => {
      if (url.includes('/api/v2/')) v2CalledOnAuthErr = true;
      return mockResponse(null, '40009', 'Sign signature error', 401);
    },
  });
  const badDiag = await authErrAdapter.runDiagnostics({ symbol: 'ZECUSDT' });
  assert.equal(badDiag.connected, false);
  assert.equal(badDiag.error, '40009');
  assert.equal(v2CalledOnAuthErr, false, 'Must not fall back to V2 on auth error');

  // 6. Strict account separation & reconciliation preview (orphan + duplicate + paper-only preserved)
  const paperWorkspace = defaultWorkspaceState(1_900_000_000_000);
  paperWorkspace.base = 100;
  paperWorkspace.cash = 92.59;
  paperWorkspace.locked = true;
  paperWorkspace.positions['Thủ công'] = {
    id: 5,
    source: 'Thủ công',
    opened: 1_899_999_000_000,
    side: 1,
    entry: 41,
    qty: 1.2,
    total: 1.2,
    margin: 10,
    stop: 39,
    cfg: { margin: 10, lev: 5, fee: 0.0006, tp: 0.02, sl: 0.02, risk: 2, target: 5, mode: 'isolated' },
  };
  paperWorkspace.logs = [
    { ts: 1_899_999_500_000, session: paperWorkspace.session, cycle: 4, source: 'Bot', symbol: 'ZECUSDT', event: 'Hạn mức lỗ phiên BOT (server)', side: 'LONG', price: 40, qty: 1, fee: 0.02, pl: -2.15 },
    { ts: 1_899_998_000_000, session: paperWorkspace.session, cycle: 3, source: 'Bot', symbol: 'ZECUSDT', event: 'Cắt lỗ', side: 'LONG', price: 41, qty: 1, fee: 0.02, pl: -0.9 },
  ];

  const recon = await reconcileExchangeState({ adapter: utaAdapter, workspaceState: paperWorkspace, symbol: 'ZECUSDT', now: 1_900_000_000_000 });
  assert.equal(recon.readOnlyPreview, true);
  assert.equal(recon.autoApplied, false);
  assert.equal(recon.synced, false);
  assert.equal(recon.paperBalance.initialBase, 100);
  assert.equal(recon.paperBalance.cloudBalance, 92.59);
  assert.equal(recon.exchangeBalance.equity, 5000.25);
  assert.equal(recon.paperOnlyPositions.length, 1, 'Paper manual position must stay isolated');
  assert.equal(recon.orphanPositions.length, 1, 'Exchange Demo position with no local Demo record flagged as orphan');
  assert.ok(recon.duplicateOrders.length >= 1, 'Duplicate open orders detected');
  assert.equal(recon.fillsSummary.totalFees, 0.012);
  assert.equal(recon.fillsSummary.totalFunding, -0.002);

  // 7. Capital protection lock diagnosis (never auto-clears, never auto-restarts)
  const riskDiag = diagnoseCapitalProtectionLock(paperWorkspace, { state: 'PAUSED', pausedAt: 1_899_999_500_000 }, 1_900_000_000_000);
  assert.equal(riskDiag.locked, true);
  assert.equal(riskDiag.triggerCode, 'SESSION_LOSS_LIMIT');
  assert.equal(riskDiag.triggeredAt, 1_899_999_500_000);
  assert.equal(riskDiag.autoCleared, false);
  assert.equal(riskDiag.autoRestart, false);
  assert.equal(riskDiag.metrics.base, 100);
  assert.equal(riskDiag.metrics.cloudBalance, 92.59);
  assert.ok(riskDiag.recoveryConditions.length >= 3);

  // 8. Instrument precision validator & min-size Demo order lifecycle test (mocked, NO real orders)
  const inst = { symbol: 'ZECUSDT', symbolStatus: 'normal', minTradeNum: 0.1, maxTradeNum: 500, tradeNumScale: 1, priceScale: 2, minTradeAmount: 5, minLeverage: 1, maxLeverage: 20 };
  const minQty = computeMinDemoOrderQty(inst, 40);
  assert.equal(minQty, 0.2, 'Min notional 5 / 40 = 0.125 rounded up to scale 1 -> 0.2');
  const badSpec = validateDemoOrderSpec({ instrument: inst, side: 'buy', qty: 0.05, price: 40, leverage: 50, availableMargin: 10, stopLoss: 45 });
  assert.equal(badSpec.ok, false);
  assert.ok(badSpec.errors.some((e) => e.code === 'INVALID_LEVERAGE'));
  assert.ok(badSpec.errors.some((e) => e.code === 'QTY_BELOW_MIN'));
  assert.ok(badSpec.errors.some((e) => e.code === 'INVALID_SL_SIDE'));

  let clock = 1_900_000_000_000;
  const now = () => clock;
  const storage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
  await storage.init();
  await storage.saveWorkspace(paperWorkspace, { now: clock });

  const demoRouter = createExecutionRouter({ mode: 'bitget-demo', adapter: utaAdapter, storage, env: fakeEnv, nowFn: now });

  // Confirmation required
  const unconfirmed = await demoRouter.runMinSizeDemoTest({ symbol: 'ZECUSDT', refPrice: 40, confirm: false, confirmText: '' });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.error, 'EXPLICIT_CONFIRMATION_REQUIRED');

  // Full mocked min-size lifecycle (entry -> fill check -> position check -> reduce-only close -> final reconcile)
  const testRes = await demoRouter.runMinSizeDemoTest({
    symbol: 'ZECUSDT',
    side: 'buy',
    leverage: 5,
    refPrice: 40,
    confirm: true,
    confirmText: 'DEMO_TEST_ORDER',
    clientOid: 'v620_demo_test_1',
    workspaceState: paperWorkspace,
    now: clock,
  });
  assert.equal(testRes.ok, true);
  assert.equal(testRes.filledQty, 0.2);
  assert.equal(testRes.steps.entryOrder.ok, true);
  assert.equal(testRes.steps.fillCheck.status, 'FILLED');
  assert.equal(testRes.steps.reduceOnlyClose.reduceOnly, true);
  assert.ok(testRes.steps.finalReconciliation.checkedAt);

  // Duplicate submission blocked via durable ledger (no second place-order sent)
  const beforeCalls = calls.filter((c) => c.url.includes('place-order')).length;
  const dupEntry = await demoRouter.executeEntry({
    symbol: 'ZECUSDT',
    side: 'buy',
    qty: 0.2,
    clientOid: testRes.entryClientOid,
    now: clock,
  });
  assert.equal(dupEntry.idempotent, true);
  assert.equal(calls.filter((c) => c.url.includes('place-order')).length, beforeCalls, 'Duplicate order must never re-hit exchange');

  // 9. API handler integration: auth gating, 48h block on demo-order-test, read-only diagnostics
  const authHandler = createAuthHandler({ storage, now });
  const botEngine = createBotEngine(storage, { executionRouter: demoRouter });
  const botHandler = createBotHandler({ storage, botEngine, executionRouter: demoRouter, now });

  const prevPass = process.env.ADMIN_PASSCODE;
  process.env.ADMIN_PASSCODE = 'V620TestPass#123';
  try {
    // Unauthenticated blocked
    const rUnauth = mockRes();
    await botHandler(mockReq({ method: 'GET', url: '/api/bot?action=bitget-diagnostics', action: 'bitget-diagnostics' }), rUnauth);
    assert.equal(rUnauth.statusCode, 401);

    const rLogin = mockRes();
    await authHandler(mockReq({ method: 'POST', action: 'login', body: { password: 'V620TestPass#123' } }), rLogin);
    assert.equal(rLogin.statusCode, 200);
    const token = rLogin.body.token;

    const rRisk = mockRes();
    await botHandler(mockReq({ method: 'GET', url: '/api/bot?action=risk-diagnostics', action: 'risk-diagnostics', headers: { authorization: `Bearer ${token}` } }), rRisk);
    assert.equal(rRisk.statusCode, 200);
    assert.equal(rRisk.body.risk.locked, true);
    assert.equal(rRisk.body.risk.triggerCode, 'SESSION_LOSS_LIMIT');
    assert.equal(rRisk.body.cronReadiness.autoRestart, false);

    // Expired 48h session still reads risk-diagnostics, blocked from demo-order-test
    clock += AUTH_MAX_AGE_MS + 1000;
    const rRiskExp = mockRes();
    await botHandler(mockReq({ method: 'GET', action: 'risk-diagnostics', headers: { authorization: `Bearer ${token}` } }), rRiskExp);
    assert.equal(rRiskExp.statusCode, 200);

    const rDemoBlocked = mockRes();
    await botHandler(
      mockReq({
        method: 'POST',
        action: 'demo-order-test',
        headers: { authorization: `Bearer ${token}` },
        body: { confirm: true, confirmText: 'DEMO_TEST_ORDER' },
      }),
      rDemoBlocked
    );
    assert.equal(rDemoBlocked.statusCode, 403);
    assert.equal(rDemoBlocked.body.error, 'REAUTH_REQUIRED_48H');
  } finally {
    if (prevPass === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prevPass;
  }

  // 10. UI static safety & V10.0.0 localization checks
  const uiSrc = fs.readFileSync('public/ui-terminal.js', 'utf8');
  assert.equal(/\.innerHTML\b/.test(uiSrc), false);
  assert.equal(/\beval\s*\(/.test(uiSrc), false);
  assert.equal(/new Function\b/.test(uiSrc), false);
  assert.ok(uiSrc.includes('DEMO_TEST_ORDER') && uiSrc.includes('bitget-diagnostics') && uiSrc.includes('risk-diagnostics'));
  assert.ok(uiSrc.includes('PAPER') && uiSrc.includes('BITGET DEMO') && uiSrc.includes('LIVE: LOCKED (OFF)'));

  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.ok(html.includes('V10.0.0'));
  assert.ok(html.includes('data-nexo-auth="locked"'));
  assert.match(html, /<canvas id="fChart" aria-label="[^"]+"><\/canvas>/);

  // 11. V6.2 P0 Hotfix: Cloud hydration readiness, bounded retry, race safety, protective exits & non-destructive recovery
  {
    const vm = await import('node:vm');
    const cloudSrc = fs.readFileSync('public/cloud-sync.js', 'utf8');
    assert.equal(/\.innerHTML\s*=/.test(cloudSrc), false, 'cloud-sync.js must not assign innerHTML');
    assert.doesNotMatch(cloudSrc, /localStorage\.(get|set)Item/, 'cloud-sync.js must not touch localStorage');

    function makeNode(tag = 'div', id = '') {
      const listeners = {};
      const node = {
        tagName: tag.toUpperCase(),
        id,
        value: '',
        _text: '',
        get textContent() { return this.children.length ? String(this._text) + this.children.map(c=>c.textContent||'').join('') : this._text; },
        set textContent(value) { this._text=value; this.children=[]; },
        innerHTML: '',
        hidden: false,
        disabled: false,
        inert: false,
        title: '',
        className: '',
        style: {},
        dataset: {},
        children: [],
        attrs: {},
        parentElement: { classList: { add() {}, remove() {} } },
        classList: { toggle() {}, add() {}, remove() {} },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        hasAttribute(k) { return k in this.attrs; },
        addEventListener(n, fn) { (listeners[n] ||= []).push(fn); },
        dispatchEvent(ev) { for (const fn of listeners[ev.type] || []) fn(ev); },
        append(...items) { this.children.push(...items); },
        replaceChildren(...items) { this._text=''; this.children = [...items]; },
        insertBefore(item) { this.children.unshift(item); },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        focus() {},
        getBoundingClientRect() { return { width: 0, height: 0 }; },
      };
      return node;
    }

    const docIds = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    const nodes = new Map(docIds.map((id) => [id, makeNode('div', id)]));
    const headerActions = makeNode('div', 'headerActions');
    const headerEl = makeNode('header');
    const layoutEl = makeNode('div', 'layout');
    const bodyEl = makeNode('body');
    const headEl = makeNode('head');

    const nowMs = 1_900_000_000_000;
    const vals = { marketSymbol: 'ZECUSDT', fFrame: '15m', fPair: 'ZECUSDT', fMode: 'isolated', fMargin: '5', fLev: '10', mMargin: '5', mLev: '10', fFee: '.06', fTp: '.5', fSl: '.4', fRisk: '2', fTarget: '5', fEarly: '12', fPeak: '15', fRecover: '5', fMaxHold: '0', fCapital: '100' };
    for (const [id, v] of Object.entries(vals)) if (nodes.has(id)) nodes.get(id).value = v;

    let syncAttempt = 0;
    let mode = 'transient-then-ok'; // 'transient-then-ok' | 'expired48h' | 'ok'
    const prodWorkspace = {
      revision: 80,
      state: {
        base: 100,
        cash: 92.59,
        closed: 4,
        wins: 2,
        locked: true,
        targetHit: false,
        logs: [{ ts: nowMs - 60_000, session: 1, cycle: 4, source: 'Bot', symbol: 'ZECUSDT', event: 'Hạn mức lỗ phiên BOT (server)', side: 'LONG', price: 40, qty: 1, fee: 0.02, pl: -2.15 }],
        positions: {
          Bot: null,
          'Thủ công': { id: 5, source: 'Thủ công', opened: nowMs - 120_000, side: 1, entry: 40, qty: 1, total: 1, margin: 8, stop: 38.5, stage: 0, real: 0, best: 40, cfg: { margin: 8, lev: 5, fee: 0.0006, tp: 0.02, sl: 0.02, risk: 2, target: 5, mode: 'isolated', manualProtection: { stop: 38.5, target: 42 } } },
        },
        pendingCloseOrders: [],
        cycle: 5,
        session: 1,
        pair: 'ZECUSDT',
        frame: '15m',
        marginMode: 'isolated',
        strategy: { margin: 5, lev: 10, fee: 0.0006, tp: 0.005, sl: 0.004, risk: 2, target: 5, early: 12, peak: 15, recover: 5, maxHold: 0, marginMode: 'isolated', pair: 'ZECUSDT', frame: '15m' },
      },
    };

    const windowEvents = {};
    const timers = [];
    const mockFetch = async (url) => {
      if (url.includes('/api/auth/status')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            needsSetup: false,
            hasEnvPasscode: true,
            authenticated: true,
            sessionId: undefined, // simulate auth transition where sessionId is initially missing before /api/sync hydrates it
            authExpired48h: mode === 'expired48h',
            canOpenNewOrders: mode !== 'expired48h',
            reauthDeadlineAt: mode === 'expired48h' ? nowMs - 1000 : nowMs + 86_400_000,
            remainingMs: mode === 'expired48h' ? 0 : 86_400_000,
            storageBackend: 'neon-postgres',
            storageConnected: true,
            storageLabel: 'Neon PostgreSQL',
            serverNow: nowMs,
          }),
        };
      }
      if (url.includes('/api/sync')) {
        syncAttempt += 1;
        if (mode === 'transient-then-ok' && syncAttempt === 1) {
          return {
            ok: false,
            status: 503,
            text: async () => JSON.stringify({ ok: false, error: 'TEMP_DB_TIMEOUT', message: 'Neon tạm quá tải' }),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            authenticated: true,
            storage: { backend: 'neon-postgres', connected: true, label: 'Neon PostgreSQL' },
            auth: {
              authenticated: true,
              sessionId: 'sess_prod_80',
              authExpired48h: mode === 'expired48h',
              canOpenNewOrders: mode !== 'expired48h',
              reauthDeadlineAt: mode === 'expired48h' ? nowMs - 1000 : nowMs + 86_400_000,
              remainingMs: mode === 'expired48h' ? 0 : 86_400_000,
            },
            workspace: prodWorkspace,
            bot: { state: 'STOPPED', revision: 12, lastServerHeartbeatAt: nowMs - 5000 },
            executionHealth: { effectiveState: 'STOPPED', isHealthy: true, tickOverdue: false, lastServerTickAt: nowMs - 5000 },
            logs: [],
            sessions: [],
            serverNow: nowMs,
          }),
        };
      }
      return { ok: true, status: 200, text: async () => '{}' };
    };

    const ctx = vm.createContext({
      console,
      Math,
      Number,
      JSON,
      String,
      Array,
      Object,
      Boolean,
      URL,
      Event: class { constructor(type) { this.type = type; } },
      CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
      AbortSignal,
      Date: class extends Date { static now() { return nowMs; } },
      setTimeout: (fn) => { timers.push(fn); return { unref() {} }; },
      clearTimeout: () => {},
      setInterval: () => ({ unref() {} }),
      clearInterval: () => {},
      requestAnimationFrame: () => 0,
      fetch: mockFetch,
      NexoNotify: { push() {} },
      NexoQuote: { symbol: 'ZECUSDT', ts: nowMs, p: 40.2, b: 40.19, a: 40.21, mark: 40.2, transport: 'test' },
      document: {
        documentElement: { lang:'vi' },
        readyState: 'complete',
        body: bodyEl,
        head: headEl,
        activeElement: null,
        getElementById: (id) => nodes.get(id) || (id === 'cloudSyncBtn' || id === 'cloudSyncDot' || id === 'cloudSyncLabel' || id === 'cloudSyncPanel' ? null : null),
        querySelector: (sel) => (sel === 'header .header-actions' ? headerActions : sel === 'header' ? headerEl : sel === 'body > .layout' ? layoutEl : null),
        querySelectorAll: () => [],
        createElement: (tag) => makeNode(tag),
        createTextNode: (t) => ({ textContent: String(t) }),
        addEventListener: () => {},
      },
      addEventListener: (name, fn) => { (windowEvents[name] ||= []).push(fn); },
      dispatchEvent: (ev) => { for (const fn of windowEvents[ev.type] || []) fn(ev); },
    });
    ctx.window = ctx;
    // Allow dynamic nodes mounted by cloud-sync.js (cloudSyncDot/Label/Panel) to be found
    const mounted = new Map();
    const origCreate = ctx.document.createElement;
    ctx.document.createElement = (tag) => {
      const n = origCreate(tag);
      const origSet = n.setAttribute.bind(n);
      n.setAttribute = (k, v) => { origSet(k, v); if (k === 'id') mounted.set(v, n); };
      Object.defineProperty(n, 'id', { get() { return this._id || ''; }, set(v) { this._id = v; if (v) mounted.set(v, this); } });
      return n;
    };
    ctx.document.getElementById = (id) => nodes.get(id) || mounted.get(id) || null;

    vm.runInContext(cloudSrc, ctx, { filename: 'cloud-sync.js' });
    // Flush initial async refreshStatus + first 503 sync
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(ctx.NexoCloud.getSnapshot().ready, false, 'Transient 503 fails closed initially');
    assert.equal(ctx.NexoCloud.getSnapshot().lastSyncErrorCode, 'TEMP_DB_TIMEOUT');
    assert.equal(ctx.NexoCloud.getSnapshot().syncRetryCount, 1, 'Bounded retry scheduled automatically');

    // Run scheduled retry -> recovers cleanly to rev 80 even with sessionId undefined -> sess_prod_80 transition!
    assert.ok(timers.length >= 1, 'Retry timer must be queued');
    timers.shift()();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const snap = ctx.NexoCloud.getSnapshot();
    assert.equal(snap.ready, true, 'Auto-recovery must hydrate ready=true despite sessionId transition');
    assert.equal(snap.workspace.revision, 80);
    assert.equal(snap.lastSyncError, '');
    assert.equal(snap.syncRetryCount, 0);
    assert.equal(ctx.NexoCloud.getPaperSummary().cash, 92.59);
    assert.equal(ctx.NexoCloud.getPaperSummary().openManual, true);

    // Late-load futures.js AFTER nexo-cloud-state already fired -> must hydrate immediately via getSnapshot()!
    for (const f of ['margin-mode.js', 'portfolio.js', 'manual-protection.js', 'protection.js', 'edge-research.js', 'candle-inspector.js', 'futures.js']) {
      vm.runInContext(fs.readFileSync('public/' + f, 'utf8'), ctx, { filename: f });
    }
    assert.match(nodes.get('fPos').textContent, /LONG/, 'Late-loaded futures.js must preserve manual position via getSnapshot()');
    assert.equal(nodes.get('fClose').disabled, false, 'Protective close must stay ENABLED even when locked=true and BOT=STOPPED');
    assert.equal(nodes.get('mEditApply').disabled, false, 'Protective SL/TP edit must stay ENABLED even when locked=true');
    assert.equal(nodes.get('fStart').disabled, true, 'BOT start must stay blocked when capital protection locked=true');
    assert.match(nodes.get('fStart').title, /khóa bảo vệ vốn/, 'Exact disabled reason must be exposed on fStart');
    assert.match(nodes.get('fProtection').textContent, /Chặn BOT:.*khóa bảo vệ vốn/, 'Exact disabled reason must appear in #fProtection');

    // Explicit non-destructive recovery workflow preserves lock, history & STOPPED bot state
    const rec = await ctx.NexoCloud.recoverSync();
    assert.equal(rec.ok, true);
    assert.equal(rec.revision, 80);
    assert.equal(ctx.NexoCloud.getPaperSummary().locked, true, 'Recovery must NOT auto-override risk lock');
    assert.equal(ctx.NexoCloud.getBotState(), 'STOPPED', 'Recovery must NOT auto-restart BOT');

    // Even when 48h session expires, protective exit remains enabled while new entries are blocked
    mode = 'expired48h';
    await ctx.NexoCloud.recoverSync();
    assert.equal(ctx.NexoCloud.canOpenNewOrders(), false);
    assert.equal(ctx.NexoCloud.canProtectiveExit(), true, 'Protective exits remain safe after 48h expiry');
    assert.equal(nodes.get('fClose').disabled, false);
    assert.equal(nodes.get('fLong').disabled, true);
    assert.match(nodes.get('fLong').title, /cần xác thực 48h/);
  }

  console.log('V10.0.0 BITGET DEMO UTA, RECONCILIATION & BOT RECOVERY TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
