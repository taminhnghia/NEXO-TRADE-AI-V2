import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import { createSyncHandler } from '../api/sync.js';
import {
  APP_VERSION,
  AUTH_MAX_AGE_MS,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  defaultWorkspaceState,
  sanitizeWorkspaceState,
} from '../api/_lib/constants.js';
import { hashToken } from '../api/_lib/auth.js';

// Load pure helpers from public/position-close.js in Node VM (no browser globals).
const pcSrc = fs.readFileSync('public/position-close.js', 'utf8');
const modObj = { exports: {} };
vm.runInNewContext(pcSrc, { module: modObj, exports: modObj.exports, console, Date, Math, Number, String, Array, Object, isFinite });
const { previewClose, filterGroupPositions, previewGroupClose, shouldTriggerLimitClose } = modObj.exports;

// 1. Pure math checks — ratio presets, custom qty, Reduce-Only clamp, LONG/SHORT fee-adjusted P/L.
const longPos = {
  id: 1,
  source: 'Thủ công',
  side: 1,
  entry: 100,
  qty: 4,
  total: 4,
  margin: 40,
  real: -0.24,
  stop: 96,
  cfg: { lev: 10, fee: 0.0006, mode: 'isolated', manualProtection: { stop: 96, target: 112 } },
};
const shortPos = {
  id: 2,
  source: 'Bot',
  side: -1,
  entry: 100,
  qty: 2,
  total: 2,
  margin: 20,
  real: -0.12,
  stop: 104,
  cfg: { lev: 10, fee: 0.0006, mode: 'isolated' },
};

const p25 = previewClose(longPos, 110, { ratio: 0.25 });
assert.equal(p25.closeQty, 1);
assert.equal(p25.remainingQty, 3);
assert.equal(p25.remainingPct, 75);
assert.equal(p25.releasedMargin, 10);
assert.equal(p25.fee, 110 * 1 * 0.0006);
assert.equal(p25.netPnl, (110 - 100) * 1 - p25.fee);
assert.equal(p25.closedFull, false);
assert.equal(p25.clamped, false);

const pCustom = previewClose(longPos, 105, { qty: 1.5 });
assert.equal(pCustom.closeQty, 1.5);
assert.equal(pCustom.remainingQty, 2.5);
assert.equal(pCustom.releasedMargin, 15);

// Oversized qty must strictly clamp (never flip opposite!)
const pClamp = previewClose(longPos, 105, { qty: 99 });
assert.equal(pClamp.closeQty, 4);
assert.equal(pClamp.remainingQty, 0);
assert.equal(pClamp.closedFull, true);
assert.equal(pClamp.clamped, true);
assert.equal(pClamp.reduceOnly, true);

// 2. Group filtering (PROFIT / LOSS evaluated AFTER closing fee)
const quoteSplit = { b: 100.01, a: 100.01, p: 100.01, mark: 100.01 };
// longPos at 100.01: gross +0.04, fee 4*100.01*0.0006 = 0.240024 => net NEGATIVE
assert.equal(filterGroupPositions([longPos, shortPos], 'PROFIT', quoteSplit).length, 0);
assert.equal(filterGroupPositions([longPos, shortPos], 'LOSS', quoteSplit).length, 2);

const quoteWinLong = { b: 105, a: 105, p: 105, mark: 105 };
assert.deepEqual([...filterGroupPositions([longPos, shortPos], 'LONG', quoteWinLong).map((p) => p.source)], ['Thủ công']);
assert.deepEqual([...filterGroupPositions([longPos, shortPos], 'SHORT', quoteWinLong).map((p) => p.source)], ['Bot']);
assert.deepEqual([...filterGroupPositions([longPos, shortPos], 'PROFIT', quoteWinLong).map((p) => p.source)], ['Thủ công']);
assert.deepEqual([...filterGroupPositions([longPos, shortPos], 'LOSS', quoteWinLong).map((p) => p.source)], ['Bot']);
assert.equal(filterGroupPositions([longPos, shortPos], 'ALL', quoteWinLong).length, 2);

const grpPrev = previewGroupClose([longPos, shortPos], 'PROFIT', quoteWinLong);
assert.equal(grpPrev.count, 1);
assert.equal(grpPrev.totalReleasedMargin, 40);

// 3. Limit Close trigger rules (Reduce-Only)
assert.equal(shouldTriggerLimitClose({ side: 1, limitPrice: 105, reduceOnly: true }, { b: 104.9, a: 105.1 }), false);
assert.equal(shouldTriggerLimitClose({ side: 1, limitPrice: 105, reduceOnly: true }, { b: 105, a: 105.2 }), true);
assert.equal(shouldTriggerLimitClose({ side: -1, limitPrice: 95, reduceOnly: true }, { b: 94.8, a: 95.1 }), false);
assert.equal(shouldTriggerLimitClose({ side: -1, limitPrice: 95, reduceOnly: true }, { b: 94.8, a: 95 }), true);
assert.equal(shouldTriggerLimitClose({ side: 1, limitPrice: 100, reduceOnly: false }, { b: 120, a: 120 }), false);

// 4. API integration tests with expired session (> 48h) — closing risk MUST still work!
const now = Date.now();
const rawToken = 'tok_adv_close_test_1234567890';
let expiredCreatedAt = now - AUTH_MAX_AGE_MS - 60_000;
const initialWs = {
  revision: 1,
  state: sanitizeWorkspaceState({
    ...defaultWorkspaceState(now),
    cash: 200,
    positions: {
      'Thủ công': structuredClone(longPos),
      Bot: structuredClone(shortPos),
    },
  }),
};

const memStorage = {
  ws: structuredClone(initialWs),
  logs: [],
  async init() {},
  getInfo() {
    return { backend: 'memory-test', connected: true, label: 'Test', warning: null };
  },
  async getSessionByTokenHash(hash) {
    if (hash !== hashToken(rawToken)) return null;
    return {
      sessionId: 'sess-1',
      email: 'owner@test.local',
      deviceLabel: 'Test Desktop',
      lastVerifiedLoginAt: expiredCreatedAt,
      revokedAt: null,
    };
  },
  async touchSession() {},
  botState: "STOPPED",
  async getBotLock() { return {state:this.botState}; },
  async getWorkspace() {
    return structuredClone(this.ws);
  },
  async saveWorkspace(nextState, { expectedRevision } = {}) {
    if (expectedRevision !== undefined && expectedRevision !== this.ws.revision) {
      return { ok: false, status: 409, error: 'REVISION_CONFLICT', message: 'Conflict' };
    }
    this.ws = { revision: this.ws.revision + 1, state: sanitizeWorkspaceState(nextState, this.ws.state) };
    return { ok: true, workspace: structuredClone(this.ws) };
  },
  async appendLog(category, title, detail, level, ts) {
    this.logs.push({ category, title, detail, level, ts });
  },
};

const handler = createSyncHandler({ storage: memStorage, now: () => now });

async function callApi(action, body, token = rawToken) {
  const payload = JSON.stringify(body || {});
  const req = Readable.from([payload]);
  req.method = 'POST';
  req.url = `/api/sync?action=${action}`;
  req.body = body || {};
  req.headers = {
    'content-type': 'application/json',
    [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    ...(token ? { cookie: `nexo_session=${token}` } : {}),
  };
  let statusCode = 200;
  let data = {};
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; statusCode = c; return this; },
    json(p) { statusCode = this.statusCode; data = p; return this; },
    end(chunk) { statusCode = this.statusCode; data = chunk ? JSON.parse(String(chunk)) : {}; },
  };
  await handler(req, res);
  return { status: statusCode, data };
}

// Unauthenticated requests blocked
const unauth = await callApi('partial-close', { source: 'Thủ công', ratio: 0.5, price: 105 }, '');
assert.equal(unauth.status, 401);

// Reject reduceOnly: false across all close endpoints
assert.equal((await callApi('partial-close', { source: 'Thủ công', ratio: 0.5, price: 105, reduceOnly: false })).status, 400);
assert.equal((await callApi('limit-close', { source: 'Thủ công', ratio: 0.5, limitPrice: 110, reduceOnly: false })).status, 400);
assert.equal((await callApi('batch-close', { group: 'ALL', price: 105, reduceOnly: false })).status, 400);

// Queue a Reduce-Only Limit Close order (clamped from qty=10 to pos.qty=4)
const lmt = await callApi('limit-close', {
  source: 'Thủ công',
  qty: 10,
  limitPrice: 112,
  closeId: 'lmt-id-1',
  reduceOnly: true,
});
assert.equal(lmt.status, 200);
assert.equal(lmt.data.order.qty, 4);
assert.equal(lmt.data.order.reduceOnly, true);

// Idempotent retry on limit-close does not duplicate
const lmtDup = await callApi('limit-close', {
  source: 'Thủ công',
  qty: 10,
  limitPrice: 112,
  closeId: 'lmt-id-1',
});
assert.equal(lmtDup.status, 200);
assert.equal(lmtDup.data.idempotent, true);
assert.equal(memStorage.ws.state.pendingCloseOrders.length, 1);

// Partial close 50% (allowed even >48h expired!), preserves SL/TP, updates protectedQty & shrinks pending limit order!
const pc50 = await callApi('partial-close', {
  source: 'Thủ công',
  ratio: 0.5,
  price: 110,
  closeId: 'pc-50-1',
  reduceOnly: true,
});
assert.equal(pc50.status, 200);
assert.equal(pc50.data.closedFull, false);
assert.equal(pc50.data.remainingQty, 2);
assert.equal(pc50.data.releasedMargin, 20);
assert.equal(memStorage.ws.state.positions['Thủ công'].stop, 96);
assert.equal(memStorage.ws.state.positions['Thủ công'].cfg.manualProtection.target, 112);
assert.equal(memStorage.ws.state.positions['Thủ công'].protectedQty, 2);
assert.equal(memStorage.ws.state.pendingCloseOrders[0].qty, 2);

// Idempotent retry on partial-close does NOT double-close!
const cashAfter50 = memStorage.ws.state.cash;
const pc50Dup = await callApi('partial-close', {
  source: 'Thủ công',
  ratio: 0.5,
  price: 110,
  closeId: 'pc-50-1',
});
assert.equal(pc50Dup.status, 200);
assert.equal(pc50Dup.data.idempotent, true);
assert.equal(memStorage.ws.state.positions['Thủ công'].qty, 2);
assert.equal(memStorage.ws.state.cash, cashAfter50);

// Cancel pending limit close order
const cancel = await callApi('cancel-limit-close', { id: lmt.data.order.id });
assert.equal(cancel.status, 200);
assert.equal(memStorage.ws.state.pendingCloseOrders.length, 0);

// Re-add limit close, then test batch-close PROFIT (closes Thủ công LONG @ 110, leaves Bot SHORT untouched)
const lmt2 = await callApi('limit-close', { source: 'Thủ công', qty: 1, limitPrice: 115, closeId: 'lmt-id-2' });
assert.equal(lmt2.status, 200);

const bcProfit = await callApi('batch-close', {
  group: 'PROFIT',
  price: 110,
  closeId: 'bc-prof-1',
  reduceOnly: true,
});
assert.equal(bcProfit.status, 200);
assert.equal(bcProfit.data.closedCount, 1);
assert.equal(memStorage.ws.state.positions['Thủ công'], null);
assert.ok(memStorage.ws.state.positions.Bot, 'Losing SHORT must stay open when closing PROFIT group');
assert.equal(memStorage.ws.state.pendingCloseOrders.length, 0, 'Pending limit orders for closed position must be cleared');

// Close remaining via oversized custom qty — clamps strictly to remaining Bot SHORT qty, never flips LONG!
const pcClamp = await callApi('partial-close', {
  source: 'Bot',
  qty: 999,
  price: 105,
  closeId: 'pc-clamp-1',
  reduceOnly: true,
});
assert.equal(pcClamp.status, 200);
assert.equal(pcClamp.data.closedFull, true);
assert.equal(pcClamp.data.remainingQty, 0);
assert.equal(memStorage.ws.state.positions.Bot, null);

// Settings must never overwrite demo cash/history; require fresh auth, inactive BOT, exact revision.
const strat={...defaultWorkspaceState(now).strategy,pair:'BTCUSDT',frame:'1H',marginMode:'cross'};
const revisionBefore=memStorage.ws.revision;
assert.equal((await callApi('strategy-settings',{strategy:strat,expectedRevision:revisionBefore})).status,403);
expiredCreatedAt=now;
memStorage.botState='RUNNING';
assert.equal((await callApi('strategy-settings',{strategy:strat,expectedRevision:revisionBefore})).status,409);
memStorage.botState='STOPPED';
assert.equal((await callApi('strategy-settings',{strategy:{...strat,lev:31},expectedRevision:revisionBefore})).status,400);
assert.equal((await callApi('strategy-settings',{strategy:strat,expectedRevision:revisionBefore-1})).status,409);
const beforeSettings=structuredClone(memStorage.ws.state);
const settings=await callApi('strategy-settings',{strategy:strat,expectedRevision:revisionBefore,base:999,cash:999,logs:[]});
assert.equal(settings.status,200);
assert.equal(memStorage.ws.state.pair,'BTCUSDT');
assert.equal(memStorage.ws.state.frame,'1H');
assert.equal(memStorage.ws.state.base,beforeSettings.base);
assert.equal(memStorage.ws.state.cash,beforeSettings.cash);
assert.deepEqual(memStorage.ws.state.logs,beforeSettings.logs);
assert.deepEqual(memStorage.ws.state.positions,beforeSettings.positions);
const badPair=await callApi('place-chart-order',{pair:'ZECUSDT',side:1,price:100,margin:1,lev:5,stop:99.6,target:101});
assert.equal(badPair.status,409);
console.log('Cloud strategy-settings: expiry, BOT lock, ranges, revision, cash/history preservation, market mismatch PASS');

// 5. Static safety invariants
assert.equal(PAPER_ONLY, true);
assert.equal(LIVE_TRADING_ENABLED, false);
assert.equal(APP_VERSION, '10.0.0');
assert.equal(/\.innerHTML\b/.test(pcSrc), false, 'position-close.js must have zero innerHTML assignments');
const indexHtml = fs.readFileSync('public/index.html', 'utf8');
assert.ok(indexHtml.indexOf('position-close.js') > 0);
assert.ok(indexHtml.indexOf('position-close.js') < indexHtml.indexOf('cloud-sync.js'));
const apiFiles = fs.readdirSync('api').filter((f) => f.endsWith('.js')).sort();
assert.deepEqual(apiFiles, ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);

console.log('ALL ADVANCED POSITION CLOSE TESTS PASSED');
