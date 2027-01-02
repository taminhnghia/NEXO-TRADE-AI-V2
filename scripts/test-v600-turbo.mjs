import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

import {
  APP_VERSION,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  defaultBotLock,
  defaultWorkspaceState,
} from '../api/_lib/constants.js';
import { hashToken } from '../api/_lib/auth.js';
import { checkRateLimit, createRateLimiter } from '../api/_lib/rateLimit.js';
import {
  buildBitgetSignature,
  createBitgetDemoAdapter,
  createExchangeAdapter,
  reconcileExchangeState,
  resolveExecutionMode,
} from '../api/_lib/bitgetAdapter.js';
import { createExecutionRouter } from '../api/_lib/execution.js';
import { buildDailyReport } from '../api/_lib/dailyReport.js';
import { createAuthHandler } from '../api/auth.js';
import { createBotHandler } from '../api/bot.js';
import { createSyncHandler } from '../api/sync.js';

function mockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
    end(chunk) { this.body = chunk ? JSON.parse(String(chunk)) : {}; return this; },
  };
}

// 1. Hard safety invariants & strict 4 Vercel serverless functions
assert.equal(APP_VERSION, '10.0.0');
assert.equal(PAPER_ONLY, true);
assert.equal(LIVE_TRADING_ENABLED, false);
assert.equal(resolveExecutionMode({ EXECUTION_MODE: 'live' }), 'paper');
assert.equal(resolveExecutionMode({ EXECUTION_MODE: 'bitget-demo' }), 'bitget-demo');
const apiFiles = fs.readdirSync('api').filter((f) => f.endsWith('.js')).sort();
assert.deepEqual(apiFiles, ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);

// 2. Live adapter permanently locked (never transmits real orders)
const liveAdapter = createExchangeAdapter('live');
assert.equal(liveAdapter.getStatus().locked, true);
assert.equal(liveAdapter.getStatus().liveTradingEnabled, false);
await assert.rejects(() => liveAdapter.placeOrder({ symbol: 'BTCUSDT', side: 1, qty: 0.01 }), /LIVE_TRADING_DISABLED|khóa cứng/);
await assert.rejects(() => liveAdapter.getBalance(), /LIVE_TRADING_DISABLED|khóa cứng/);

// 3. Bitget Demo adapter (fully mocked fetchFn — zero real network or orders)
const fakeEnv = {
  BITGET_DEMO_API_KEY: 'demo-key-placeholder',
  BITGET_DEMO_API_SECRET: 'demo-secret-placeholder',
  BITGET_DEMO_PASSPHRASE: 'demo-pass-placeholder',
  BITGET_DEMO_API_VERSION: 'v2-mix',
};
const sig = buildBitgetSignature({
  timestamp: '1700000000000',
  method: 'POST',
  requestPath: '/api/v2/mix/order/place-order',
  body: '{"symbol":"BTCUSDT"}',
  secret: fakeEnv.BITGET_DEMO_API_SECRET,
});
assert.ok(typeof sig === 'string' && sig.length >= 20);

const capturedCalls = [];
const mockFetch = async (url, init) => {
  capturedCalls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
  if (url.includes('/order/place-order')) {
    return new Response(JSON.stringify({ code: '00000', data: { orderId: 'bg_ord_1', clientOid: JSON.parse(init.body).clientOid } }), { status: 200 });
  }
  if (url.includes('/order/cancel-order')) {
    return new Response(JSON.stringify({ code: '00000', data: { orderId: 'bg_ord_1' } }), { status: 200 });
  }
  if (url.includes('/order/detail')) {
    return new Response(JSON.stringify({ code: '00000', data: { orderId: 'bg_ord_1', state: 'partially_filled', size: '0.1', baseVolume: '0.04', priceAvg: '90000', fee: '-0.2' } }), { status: 200 });
  }
  if (url.includes('/account/accounts')) {
    return new Response(JSON.stringify({ code: '00000', data: [{ marginCoin: 'USDT', accountEquity: '1005.5', available: '800', locked: '205.5', unrealizedPL: '5.5' }] }), { status: 200 });
  }
  if (url.includes('/position/all-position')) {
    return new Response(JSON.stringify({ code: '00000', data: [{ symbol: 'ZECUSDT', holdSide: 'long', total: '2.5', openPriceAvg: '40', marginSize: '20', leverage: '5', unrealizedPL: '5' }] }), { status: 200 });
  }
  if (url.includes('/order/fills')) {
    return new Response(JSON.stringify({ code: '00000', data: { fillList: [{ tradeId: 't1', orderId: 'bg_ord_1', symbol: 'ZECUSDT', side: 'buy', baseVolume: '1', price: '40', feeDetail: [{ totalFee: '-0.024' }], funding: '-0.01', profit: '0', cTime: '1700000000000' }] } }), { status: 200 });
  }
  return new Response(JSON.stringify({ code: '00000', data: {} }), { status: 200 });
};

const demoAdapter = createBitgetDemoAdapter({ fetchFn: mockFetch, env: fakeEnv, nowFn: () => 1700000000000 });
const placed = await demoAdapter.placeOrder({
  symbol: 'ZECUSDT',
  side: 1,
  orderType: 'limit',
  qty: 2,
  price: 39.5,
  stopLoss: 38.5,
  takeProfit: 42.0,
  clientOid: 'cid_test_1',
});
assert.equal(placed.ok, true);
assert.equal(placed.orderId, 'bg_ord_1');
assert.equal(capturedCalls[0].headers.paptrading, '1', 'Bitget Demo MUST send paptrading:1 header');
assert.equal(capturedCalls[0].body.presetStopLossPrice, '38.5');
assert.equal(capturedCalls[0].body.presetStopSurplusPrice, '42');

const detail = await demoAdapter.getOrderDetail({ symbol: 'ZECUSDT', orderId: 'bg_ord_1' });
assert.equal(detail.status, 'PARTIAL');
assert.equal(detail.filledQty, 0.04);
assert.ok(Math.abs(detail.remainingQty - 0.06) < 1e-9);

const cancelled = await demoAdapter.cancelOrder({ symbol: 'ZECUSDT', orderId: 'bg_ord_1' });
assert.equal(cancelled.ok, true);

const fills = await demoAdapter.getFills({ symbol: 'ZECUSDT' });
assert.equal(fills.length, 1);
assert.equal(fills[0].fee, -0.024);
assert.equal(fills[0].funding, -0.01);

const closed = await demoAdapter.closePosition({ symbol: 'ZECUSDT', side: 1, qty: 2, clientOid: 'cid_close_1' });
assert.equal(closed.reduceOnly, true);
assert.equal(capturedCalls.at(-1).body.reduceOnly, 'YES');
assert.equal(capturedCalls.at(-1).body.side, 'sell');

// Reconciliation catches mismatch between local Bitget Demo state (qty 1) and exchange (qty 2.5)
const wsState = defaultWorkspaceState(1700000000000);
wsState.pair = 'ZECUSDT';
wsState.positions.Bot = { source: 'Bot', side: 1, qty: 1, entry: 40, margin: 8, cfg: { lev: 5 }, execution: { mode: 'bitget-demo' } };
const rec = await reconcileExchangeState({ adapter: demoAdapter, workspaceState: wsState, symbol: 'ZECUSDT', now: 1700000000000 });
assert.equal(rec.synced, false);
assert.equal(rec.mismatches.length, 1);
assert.equal(rec.mismatches[0].delta, 1.5);

// Timeout handling
const timeoutAdapter = createBitgetDemoAdapter({
  fetchFn: async (_u, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        reject(e);
      });
    }),
  env: fakeEnv,
  timeoutMs: 25,
});
await assert.rejects(() => timeoutAdapter.getBalance(), (err) => err.code === 'EXCHANGE_TIMEOUT');

// 4. Execution router: idempotency, stale quote blocking, failed exit recovery
const router = createExecutionRouter({ adapter: demoAdapter, nowFn: () => 1700000000000 });
const e1 = await router.executeEntry({ symbol: 'ZECUSDT', side: 1, qty: 1, clientOid: 'dup_1', quoteTs: 1700000000000, now: 1700000000000 });
const e2 = await router.executeEntry({ symbol: 'ZECUSDT', side: 1, qty: 1, clientOid: 'dup_1', quoteTs: 1700000000000, now: 1700000000000 });
assert.equal(e1.ok, true);
assert.equal(e2.idempotent, true);

const stale = await router.executeEntry({ symbol: 'ZECUSDT', side: 1, qty: 1, clientOid: 'stale_1', quoteTs: 1700000000000 - 60_000, now: 1700000000000 });
assert.equal(stale.ok, false);
assert.equal(stale.error, 'STALE_QUOTE_REJECTED');

const failRouter = createExecutionRouter({ adapter: timeoutAdapter, nowFn: () => 1700000000000 });
const failedExit = await failRouter.executeExit({ symbol: 'ZECUSDT', side: 1, qty: 1, clientOid: 'exit_fail_1' });
assert.equal(failedExit.ok, false);
assert.equal(failedExit.requiresRecovery, true);
assert.equal(failedExit.reduceOnly, true);

// 5. Rate limiter blocks bursts and resets after window
const store = new Map();
assert.equal(checkRateLimit('login:1.2.3.4', { max: 3, windowMs: 10_000, now: 1000, store }).ok, true);
assert.equal(checkRateLimit('login:1.2.3.4', { max: 3, windowMs: 10_000, now: 2000, store }).ok, true);
assert.equal(checkRateLimit('login:1.2.3.4', { max: 3, windowMs: 10_000, now: 3000, store }).ok, true);
const blocked = checkRateLimit('login:1.2.3.4', { max: 3, windowMs: 10_000, now: 4000, store });
assert.equal(blocked.ok, false);
assert.ok(blocked.retryAfterSec >= 1);
assert.equal(checkRateLimit('login:1.2.3.4', { max: 3, windowMs: 10_000, now: 12_000, store }).ok, true);

// 6. API handlers: auth rate limit, safe exchange-status (zero secrets), reconcile, daily-report
const now = 1700000000000;
const validToken = 'tok_v6_valid';
const validHash = hashToken(validToken);
const session = {
  sessionId: 'sess-1',
  tokenHash: validHash,
  email: 'owner@local',
  deviceLabel: 'Test',
  lastVerifiedLoginAt: now - 1000,
  revokedAt: null,
};
const memLogs = [];
const memStorage = {
  init: async () => {},
  getInfo: () => ({ backend: 'local-file', connected: true, runtimeMode: 'SERVER_IN_PROCESS' }),
  getAuthConfig: async () => null,
  getSessionByTokenHash: async (h) => (h === validHash ? session : null),
  touchSession: async () => {},
  getWorkspace: async () => ({ state: { ...wsState, logs: [{ ts: now - 60_000, event: 'MANUAL CLOSE', pl: 3.5, fee: 0.2 }, { ts: now - 30_000, event: 'HARD STOP', pl: -1.1, fee: 0.15 }] }, revision: 1 }),
  getBotLock: async () => defaultBotLock(now),
  appendLog: async (type, title, detail) => { memLogs.push({ type, title, detail }); },
  listLogs: async () => memLogs,
  listSessions: async () => [session],
};

const authHandler = createAuthHandler({ storage: memStorage, rateLimiter: createRateLimiter(), now: () => now });
for (let i = 0; i < 8; i++) {
  const res = mockRes();
  await authHandler({ method: 'POST', query: { action: 'login' }, headers: { 'x-forwarded-for': '9.9.9.9' }, body: { password: 'wrong' } }, res);
}
const rlRes = mockRes();
await authHandler({ method: 'POST', query: { action: 'login' }, headers: { 'x-forwarded-for': '9.9.9.9' }, body: { password: 'wrong' } }, rlRes);
assert.equal(rlRes.statusCode, 429);
assert.equal(rlRes.body.error, 'RATE_LIMITED');
assert.ok(rlRes.headers['retry-after']);

const botHandler = createBotHandler({ storage: memStorage, botEngine: {}, executionRouter: router, now: () => now });
const exStatusRes = mockRes();
await botHandler({ method: 'GET', query: { action: 'exchange-status' }, headers: {} }, exStatusRes);
assert.equal(exStatusRes.statusCode, 200);
assert.equal(exStatusRes.body.exchange.liveTradingEnabled, false);
assert.equal(exStatusRes.body.exchange.withdrawalAllowed, false);
const serialized = JSON.stringify(exStatusRes.body);
assert.equal(serialized.includes('demo-secret'), false, 'Secrets must never appear in exchange-status');
assert.equal(serialized.includes('demo-key'), false, 'API keys must never appear in exchange-status');

const recRes = mockRes();
await botHandler({ method: 'POST', query: { action: 'reconcile' }, headers: { authorization: `Bearer ${validToken}` }, body: {} }, recRes);
assert.equal(recRes.statusCode, 200);
assert.equal(recRes.body.synced, false);

const syncHandler = createSyncHandler({ storage: memStorage, now: () => now });
const drRes = mockRes();
await syncHandler({ method: 'GET', query: { action: 'daily-report' }, headers: { authorization: `Bearer ${validToken}` } }, drRes);
assert.equal(drRes.statusCode, 200);
assert.equal(drRes.body.netPnl24h, 2.4);
assert.equal(drRes.body.totalFees24h, 0.35);
assert.equal(drRes.body.wins24h, 1);
assert.equal(drRes.body.losses24h, 1);

const directDr = buildDailyReport({ ...wsState, logs: [] }, defaultBotLock(now), now);
assert.equal(directDr.closedTrades24h, 0);
assert.equal(directDr.paperOnly, true);

// 7. Unified chart tooltip collision avoidance (desktop + 360px mobile)
const ctSrc = fs.readFileSync('public/chart-trading.js', 'utf8');
const mockDoc = {
  readyState: 'loading',
  addEventListener() {},
  getElementById() { return null; },
  head: { append() {} },
};
const ctCtx = vm.createContext({
  window: null,
  document: mockDoc,
  console,
  Math,
  Number,
  Date,
  Array,
  Object,
  String,
  Boolean,
  Set,
  Map,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  requestAnimationFrame: (fn) => fn(),
});
ctCtx.window = ctCtx;
ctCtx.window.addEventListener = () => {};
vm.runInContext(ctSrc, ctCtx, { filename: 'chart-trading.js' });
const place = ctCtx.window.NexoChartTrading.computeTooltipPlacement;
assert.equal(typeof place, 'function');

// Right edge near price axis: must flip left & stay within plotWidth
const rightEdge = place({ anchorX: 600, anchorY: 120, panelW: 200, panelH: 100, plotWidth: 620, top: 9, bottom: 300 });
assert.ok(rightEdge.left + 200 <= 620);
assert.ok(rightEdge.left < 600);

// Obstacle dodging: order badge covering preferred right side forces placement elsewhere
const dodged = place({
  anchorX: 150,
  anchorY: 140,
  panelW: 190,
  panelH: 80,
  plotWidth: 620,
  top: 9,
  bottom: 300,
  obstacles: [{ left: 160, top: 95, width: 220, height: 95 }],
});
const dodgedOverlaps = !(
  dodged.left + 190 <= 160 ||
  160 + 220 <= dodged.left ||
  dodged.top + 80 <= 95 ||
  95 + 95 <= dodged.top
);
assert.equal(dodgedOverlaps, false, 'Tooltip must dodge order badge obstacle');

// Narrow mobile viewport (360px total, ~300px plotWidth)
const mobilePos = place({ anchorX: 250, anchorY: 180, panelW: 200, panelH: 96, plotWidth: 300, top: 8, bottom: 260 });
assert.ok(mobilePos.left >= 4 && mobilePos.left + 200 <= 296);
assert.ok(mobilePos.top >= 12 && mobilePos.top + 96 <= 256);

// 8. UI Acceptance Hotfix & security checks on HTML / JS
const html = fs.readFileSync('public/index.html', 'utf8');
assert.match(html, /id="appVersionBadge"[^>]*>V10\.0\.0/, 'Version badge must display V10.0.0');
assert.match(html, /<canvas id="fChart" aria-label="[^"]+"><\/canvas>/, 'Native title attribute must be removed from #fChart');
assert.ok(html.includes('id="emergencyStopBtn"'), 'Emergency Stop must be visible in terminal rail');
assert.ok(html.includes('id="strategyLabPage"'), 'Strategy Lab page must be mounted');
assert.ok(html.includes('id="nexoAuthGate"'), 'Auth gate banner must be mounted');
assert.ok(html.includes('id="langToggle"') && html.includes('id="themeToggle"'), 'VI/EN and theme toggles must exist');
assert.ok(html.includes('strategy-lab.js?v=10.0.0') && html.includes('ui-terminal.js?v=10.0.0'));

const uiSrc = fs.readFileSync('public/ui-terminal.js', 'utf8');
for (const [name, src] of [['ui-terminal.js', uiSrc], ['chart-trading.js', ctSrc]]) {
  assert.equal(/\.innerHTML\b/.test(src), false, `${name} must contain zero innerHTML`);
  assert.equal(/\beval\s*\(/.test(src), false, `${name} must contain zero eval`);
  assert.equal(/new Function\b/.test(src), false, `${name} must contain zero new Function`);
}
assert.equal(fs.existsSync('.github/workflows/ci.yml'), true);
assert.ok(fs.readFileSync('.env.example', 'utf8').includes('LIVE_TRADING_ENABLED=false'));

console.log('V6.0 TURBO + UI HOTFIX + UNIFIED TOOLTIP TESTS PASSED');
