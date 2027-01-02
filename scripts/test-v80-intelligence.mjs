import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APP_VERSION, LIVE_TRADING_ENABLED, PAPER_ONLY, defaultWorkspaceState } from '../api/_lib/constants.js';
import { createBitgetDemoAdapter } from '../api/_lib/bitgetAdapter.js';
import { switchExecutionMode } from '../api/_lib/modeProfiles.js';
import { createSessionToken, hashToken } from '../api/_lib/auth.js';
import { createStorage } from '../api/_lib/storage.js';
import { createBotHandler } from '../api/bot.js';
import { createSyncHandler } from '../api/sync.js';
import { createExecutionRouter } from '../api/_lib/execution.js';
import {
  answerV8Copilot,
  buildV8IntelligenceSnapshot,
  executeSafeReversePosition,
  scanV8MarketRadar,
} from '../api/_lib/v8Intelligence.js';

import '../public/nexo-v8-engine.js';
const V8 = globalThis.NexoV8Engine;

function makeBars(count = 100, trend = 0.002, start = 100, vol = 1000) {
  const out = [];
  let p = start;
  const t0 = 1_760_000_000_000;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.4) * 0.002;
    const o = p;
    const c = p * (1 + trend + wave);
    const h = Math.max(o, c) * 1.003;
    const l = Math.min(o, c) * 0.997;
    out.push({ t: t0 + i * 900_000, o, h, l, c, v: vol * (0.9 + (i % 5) * 0.08) });
    p = c;
  }
  return out;
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    end(payload) { this.body = typeof payload === 'string' ? JSON.parse(payload) : payload; },
  };
}

async function run() {
  const now = 1_765_000_000_000;

  // 1. Version & hard safety invariants
  assert.equal(APP_VERSION, '10.0.0');
  assert.equal(PAPER_ONLY, true);
  assert.equal(LIVE_TRADING_ENABLED, false);
  const apiEntries = fs.readdirSync('api').filter((f) => f.endsWith('.js')).sort();
  assert.deepEqual(apiEntries, ['auth.js', 'bot.js', 'db-health.js', 'sync.js'], 'Must keep strictly 4 API entry files');

  // 2. 12 Agents, 15 BOT states, 8 Regimes, 24 Strategies (ZERO Martingale)
  assert.equal(V8.AGENT_DEFS.length, 12);
  assert.equal(V8.BOT_STATES.length, 15);
  assert.equal(V8.MARKET_REGIMES.length, 8);
  assert.equal(V8.STRATEGY_REGISTRY.length, 24);
  assert.equal(V8.STRATEGY_REGISTRY.filter((s) => s.martingale).length, 0, 'Strictly zero Martingale strategies');

  // 3. Regime detection & Smart Signal scoring (explicitly NOT probability)
  const bullBars = makeBars(100, 0.004, 100);
  const bullBreakout = V8.detectMarketRegime(bullBars, { spreadBps: 2 });
  assert.equal(bullBreakout.regime, 'BREAKOUT');

  // Pullback bar stays inside Donchian 20 while EMA21 > EMA55 -> BULL_TREND
  const bullTrendBars = [...bullBars];
  const lastB = bullTrendBars[bullTrendBars.length - 1];
  bullTrendBars[bullTrendBars.length - 1] = { ...lastB, o: lastB.c * 0.99, h: lastB.c * 0.992, l: lastB.c * 0.985, c: lastB.c * 0.988 };
  assert.equal(V8.detectMarketRegime(bullTrendBars, { spreadBps: 2 }).regime, 'BULL_TREND');

  const bearBars = makeBars(100, -0.004, 100);
  const bearTrendBars = [...bearBars];
  const lastS = bearTrendBars[bearTrendBars.length - 1];
  bearTrendBars[bearTrendBars.length - 1] = { ...lastS, o: lastS.c * 1.01, h: lastS.c * 1.015, l: lastS.c * 1.008, c: lastS.c * 1.012 };
  assert.equal(V8.detectMarketRegime(bearTrendBars, { spreadBps: 2 }).regime, 'BEAR_TREND');

  const lowLiq = V8.detectMarketRegime(bullBars, { spreadBps: 45 });
  assert.equal(lowLiq.regime, 'LOW_LIQUIDITY');

  const sig = V8.buildSmartSignal(bullBars, { symbol: 'BTCUSDT', timeframe: '15m', now });
  assert.equal(sig.isCalibratedProbability, false);
  assert.ok(sig.signalScore >= 0 && sig.signalScore <= 100);

  // 4. Champion-Challenger rejects overfit / tiny sample / negative expectancy
  const rejectSmall = V8.evaluateChampionChallenger(null, { sampleSize: 8, expectancy: 1.5, profitFactor: 2.0, maxDrawdownPct: 3 });
  assert.equal(rejectSmall.promote, false);
  assert.ok(rejectSmall.reasons.some((r) => r.includes('SAMPLE_TOO_SMALL')));

  const rejectNeg = V8.evaluateChampionChallenger(null, { sampleSize: 40, expectancy: -0.2, profitFactor: 0.9, maxDrawdownPct: 6 });
  assert.equal(rejectNeg.promote, false);
  assert.ok(rejectNeg.reasons.includes('NON_POSITIVE_EXPECTANCY'));

  const promote = V8.evaluateChampionChallenger(
    { sampleSize: 35, expectancy: 0.2, maxDrawdownPct: 5 },
    { sampleSize: 40, expectancy: 0.35, profitFactor: 1.6, maxDrawdownPct: 4 }
  );
  assert.equal(promote.promote, true);
  assert.equal(promote.requiresHumanApproval, true);

  // 5. Strategy Drift Detection & deterministic Block Bootstrap
  const drift = V8.detectStrategyDrift(
    { sampleSize: 30, winRatePct: 60, maxDrawdownPct: 3, expectancy: 0.4 },
    { sampleSize: 15, winRatePct: 35, maxDrawdownPct: 8, expectancy: -0.2 }
  );
  assert.equal(drift.level, 'CRITICAL');
  const bs1 = V8.runBlockBootstrap([1, -0.5, 0.8, -0.4, 1.2, -0.3, 0.6, -0.2], { iterations: 100, seed: 42 });
  const bs2 = V8.runBlockBootstrap([1, -0.5, 0.8, -0.4, 1.2, -0.3, 0.6, -0.2], { iterations: 100, seed: 42 });
  assert.deepEqual(bs1, bs2, 'Block bootstrap must be deterministic');

  // 6. Capital Guardian & Anti-Martingale Sizing
  const sizeCalm = V8.computeDynamicPositionSize({ equity: 100, riskPct: 1, entryPrice: 100, stopLoss: 98, maxMargin: 20, maxLeverage: 10, lossStreak: 0 });
  const sizeStreak = V8.computeDynamicPositionSize({ equity: 100, riskPct: 1, entryPrice: 100, stopLoss: 98, maxMargin: 20, maxLeverage: 10, lossStreak: 2 });
  assert.ok(sizeStreak.qty < sizeCalm.qty, 'Anti-Martingale must throttle DOWN during losing streaks');

  const blocked = V8.evaluateCapitalGuardian(
    { leverage: 25, notional: 500, spreadBps: 40, expectedRR: 0.5 },
    { ...defaultWorkspaceState(now), locked: true },
    { state: 'STOPPED' },
    { liveTradingRequested: true, now }
  );
  assert.equal(blocked.approved, false);
  assert.equal(blocked.overrideAllowed, false);
  assert.ok(blocked.blocks.includes('LIVE_TRADING_DISABLED'));
  assert.ok(blocked.blocks.includes('CAPITAL_PROTECTION_LOCKED'));
  assert.ok(blocked.blocks.includes('MAX_LEVERAGE_EXCEEDED'));

  // 7. Enhanced checkFlatAccount — exact API error attribution & V2/V3 pagination fail-closed
  const adapterFailPlan = createBitgetDemoAdapter({
    env: { BITGET_DEMO_API_KEY: 'k', BITGET_DEMO_API_SECRET: 's', BITGET_DEMO_PASSPHRASE: 'p', BITGET_DEMO_API_VERSION: 'v2-mix' },
    fetchFn: async (url) => {
      const s = String(url);
      if (s.includes('planType=track_plan')) {
        return { ok: false, status: 403, async json() { return { code: '40014', msg: 'Permission denied' }; } };
      }
      return { ok: true, status: 200, async json() { return { code: '00000', data: s.includes('all-position') ? [] : { entrustedList: [] } }; } };
    },
  });
  const failRes = await adapterFailPlan.checkFlatAccount();
  assert.equal(failRes.verified, false);
  assert.equal(failRes.flat, false);
  assert.equal(failRes.failedStep, 'plan_track_plan');
  assert.equal(failRes.errorCode, '40014');

  const adapterEndId = createBitgetDemoAdapter({
    env: { BITGET_DEMO_API_KEY: 'k', BITGET_DEMO_API_SECRET: 's', BITGET_DEMO_PASSPHRASE: 'p', BITGET_DEMO_API_VERSION: 'v2-mix' },
    fetchFn: async (url) => ({
      ok: true,
      status: 200,
      async json() {
        return { code: '00000', data: String(url).includes('all-position') ? { list: [], endId: '123456' } : { entrustedList: [] } };
      },
    }),
  });
  const pageRes = await adapterEndId.checkFlatAccount();
  assert.equal(pageRes.verified, false);
  assert.equal(pageRes.flat, false);
  assert.equal(pageRes.failedStep, 'pagination_incomplete');

  const storage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
  await storage.init();
  const modeStorage = {
    ...storage,
    getModeControl: async () => ({ supported: true, activeMode: 'paper', busy: false, profiles: {} }),
    getModeSnapshot: async () => {
      const ws = await storage.getWorkspace();
      return { revision: ws.revision, activeMode: 'paper', state: ws.state, importedEventKeys: [], unresolved: false, demoHistory: false, profiles: {} };
    },
  };
  const swFail = await switchExecutionMode({
    storage: modeStorage,
    targetMode: 'bitget-demo',
    configuredMode: 'paper',
    expectedRevision: (await storage.getWorkspace()).revision,
    confirm: true,
    now,
    adapter: adapterFailPlan,
  });
  assert.equal(swFail.ok, false);
  assert.equal(swFail.failedStep, 'plan_track_plan');
  assert.equal(swFail.detailCode, '40014');

  // 8. Two-step safe reverse-position: cancels Step 2 if Step 1 fails!
  const ws0 = await storage.getWorkspace();
  const seeded = structuredClone(ws0.state);
  seeded.pair = 'BTCUSDT';
  seeded.positions['Thủ công'] = {
    id: 1,
    source: 'Thủ công',
    opened: now,
    side: 1,
    entry: 100,
    anchor: 100,
    qty: 0.5,
    total: 0.5,
    margin: 10,
    adds: 1,
    stage: 0,
    real: -0.03,
    best: 100,
    stop: 99,
    stopType: 'HARD_STOP',
    peakROE: 0,
    reversed: false,
    lastCheckedBar: 0,
    cfg: { ...seeded.strategy, margin: 10, lev: 5, fee: 0.0006, sl: 0.005, tp: 0.01, mode: 'isolated' },
  };
  await storage.saveWorkspace(seeded, { expectedRevision: ws0.revision, now });
  const ws1 = await storage.getWorkspace();

  const failingRouter = {
    mode: 'bitget-demo',
    async executeExit() { return { ok: false, unknownOrder: true, error: 'TIMEOUT' }; },
    async executeEntry() { throw new Error('MUST NOT OPEN STEP 2 WHEN STEP 1 FAILED'); },
  };
  // Cross-mode guard: paper position must never be closed by bitget-demo router
  const revMixed = await executeSafeReversePosition({
    storage,
    executionRouter: failingRouter,
    body: { confirm: true, source: 'Thủ công', price: 101, expectedRevision: ws1.revision },
    now,
  });
  assert.equal(revMixed.ok, false);
  assert.equal(revMixed.error, 'MIXED_EXECUTION_EXPOSURE');

  // Matching bitget-demo position: Step 1 failure must abort Step 2 completely
  const demoSeeded = structuredClone(ws1.state);
  demoSeeded.positions['Thủ công'].execution = { mode: 'bitget-demo', clientOid: 'demo_1' };
  await storage.saveWorkspace(demoSeeded, { expectedRevision: ws1.revision, now });
  const wsDemo = await storage.getWorkspace();
  const revBlocked = await executeSafeReversePosition({
    storage,
    executionRouter: failingRouter,
    body: { confirm: true, source: 'Thủ công', price: 101, expectedRevision: wsDemo.revision },
    now,
  });
  assert.equal(revBlocked.ok, false);
  assert.equal(revBlocked.error, 'REVERSE_CLOSE_UNKNOWN');
  assert.equal(revBlocked.step2Open, null);

  // Restore paper position for paper two-step reverse check
  const paperRestored = structuredClone(wsDemo.state);
  paperRestored.positions['Thủ công'].execution = { mode: 'paper' };
  await storage.saveWorkspace(paperRestored, { expectedRevision: wsDemo.revision, now });
  const wsPaper = await storage.getWorkspace();

  // Paper two-step reverse succeeds cleanly
  const paperRouter = createExecutionRouter({ mode: 'paper', storage, nowFn: () => now });
  const revOk = await executeSafeReversePosition({
    storage,
    executionRouter: paperRouter,
    body: { confirm: true, source: 'Thủ công', price: 101, stopLoss: 102, takeProfit: 99, expectedRevision: wsPaper.revision },
    now,
  });
  assert.equal(revOk.ok, true);
  assert.equal(revOk.twoStepConfirmed, true);
  assert.equal(revOk.position.side, -1);

  // 9. API Auth gating + V8 intelligence, radar & deterministic Copilot
  const tok = createSessionToken();
  await storage.createSession({ tokenHash: hashToken(tok), sessionId: 'sess_v8_test', deviceLabel: 'TestDevice', now });
  const botHandler = createBotHandler({
    storage,
    botEngine: { runTick: async () => ({ ok: true }) },
    executionRouter: paperRouter,
    v8Bars: bullBars,
    v8MarketProvider: async (sym) => ({ quote: { p: 105, b: 104.9, a: 105.1, funding: 0.0001 }, bars: bullBars, symbol: sym }),
    now: () => now,
  });

  // Unauthenticated must return 401
  const resUnauth = makeRes();
  await botHandler({ method: 'GET', url: '/api/bot?action=v8-intelligence', query: { action: 'v8-intelligence' }, headers: {} }, resUnauth);
  assert.equal(resUnauth.statusCode, 401);

  const authHeaders = { authorization: `Bearer ${tok}`, 'x-requested-with': 'NEXOTradeAI' };
  const resIntel = makeRes();
  await botHandler({ method: 'GET', url: '/api/bot?action=v8-intelligence', query: { action: 'v8-intelligence' }, headers: authHeaders }, resIntel);
  assert.equal(resIntel.statusCode, 200);
  assert.equal(resIntel.body.agents.length, 12);
  assert.equal(resIntel.body.strategySummary.total, 24);
  assert.equal(resIntel.body.liveTradingEnabled, false);

  const resRadar = makeRes();
  await botHandler({ method: 'GET', url: '/api/bot?action=v8-radar', query: { action: 'v8-radar' }, headers: authHeaders }, resRadar);
  assert.equal(resRadar.statusCode, 200);
  assert.equal(resRadar.body.isCalibratedProbability, false);
  assert.ok(resRadar.body.items.length === 5);

  const resCopilot = makeRes();
  await botHandler({
    method: 'POST',
    url: '/api/bot?action=v8-copilot',
    query: { action: 'v8-copilot' },
    headers: authHeaders,
    body: { query: 'Tại sao không vào lệnh?', lang: 'vi' },
  }, resCopilot);
  assert.equal(resCopilot.statusCode, 200);
  assert.equal(resCopilot.body.deterministic, true);
  assert.equal(resCopilot.body.canPlaceOrders, false);
  assert.equal(resCopilot.body.canOverrideRisk, false);

  // Sync reverse-position requires confirm: true and auth
  const syncHandler = createSyncHandler({ storage, executionRouter: paperRouter, now: () => now });
  const resSyncRev = makeRes();
  await syncHandler({
    method: 'POST',
    url: '/api/sync?action=reverse-position',
    query: { action: 'reverse-position' },
    headers: authHeaders,
    body: { confirm: false, price: 100 },
  }, resSyncRev);
  assert.equal(resSyncRev.statusCode, 400);
  assert.equal(resSyncRev.body.error, 'EXPLICIT_CONFIRMATION_REQUIRED');

  // 10. Static UI safety (zero innerHTML / eval / new Function in new V8.0 modules)
  for (const file of ['public/nexo-v8-engine.js', 'public/v8-os.js']) {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(!/\.innerHTML\s*=|\.outerHTML\s*=|document\.write\(|\beval\(|new Function\(/.test(src), `${file} must not use unsafe DOM/eval sinks`);
  }
  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.ok(html.includes('nexo-v8-engine.js?v=10.0.0'));
  assert.ok(html.includes('v8-os.js?v=10.0.0'));
  assert.ok(html.includes('data-nexo-auth="locked"'));
  assert.ok(fs.existsSync('public/whitepaper.md'));

  console.log('V8.0 INTELLIGENT TRADING OS TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
