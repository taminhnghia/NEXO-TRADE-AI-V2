import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import { createBotHandler } from '../api/bot.js';
import { hashToken } from '../api/_lib/auth.js';
import {
  APP_VERSION,
  AUTH_MAX_AGE_MS,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  defaultBotLock,
} from '../api/_lib/constants.js';

// Load pure modules in Node VM
const ctx = vm.createContext({ Math, Number, Date, Array, Map, Set, Object, isFinite });
ctx.window = ctx;
ctx.globalThis = ctx;
for (const file of ['indicators.js', 'fibonacci.js', 'protection.js', 'adaptive-risk.js', 'strategy-lab.js']) {
  vm.runInContext(fs.readFileSync(`public/${file}`, 'utf8'), ctx, { filename: file });
}
const lab = ctx.NexoStrategyLab;
const ind = ctx.NexoIndicators;
const adapt = ctx.NexoAdaptiveRisk;

// Build deterministic synthetic trend + sideways bars ONLY for unit testing math (never used as backtest evidence).
const bars = [];
let price = 100;
const baseTs = 1_700_000_000_000;
for (let i = 0; i < 320; i++) {
  const drift = i < 250 ? 0.12 : 0.0;
  const wave = Math.sin(i / 6) * 0.45;
  const o = price;
  const c = Math.max(10, o + drift + wave * 0.3);
  const h = Math.max(o, c) + 0.35;
  const l = Math.min(o, c) - 0.35;
  bars.push({ t: baseTs + i * 900_000, o, h, l, c, v: 1000 + (i % 7) * 150 });
  price = c;
}
const d = ind.compute(bars);
const atrSeries = adapt.computeATR(bars, 14);

// 1. Strategy Lab registry & pure regime classification
assert.deepEqual([...lab.STRATEGY_IDS], ['TREND_FOLLOWING', 'BREAKOUT', 'PULLBACK', 'MEAN_REVERSION', 'MOMENTUM', 'ORDER_FLOW']);
const reg = lab.detectMarketRegime(bars, d, 240, atrSeries);
assert.ok(['UPTREND', 'DOWNTREND', 'SIDEWAYS', 'REVERSAL', 'UNKNOWN'].includes(reg.regime));

// 2. ORDER_FLOW MUST return HOLD/unavailable without live observed book/fills (zero fabricated data!)
const ofEmpty = lab.evaluateStrategy('ORDER_FLOW', { bars, d, i: 260, atrSeries });
assert.equal(ofEmpty.side, 0);
assert.equal(ofEmpty.unavailable, true);

const ofLiveBuy = lab.evaluateStrategy('ORDER_FLOW', {
  bars,
  d,
  i: 260,
  atrSeries,
  orderFlow: { observed: true, buyRatio: 0.72, volumeDelta: 500, cvdSlope: 1.2 },
});
assert.equal(ofLiveBuy.side, 1);

// 3. Dynamic sizing splits risk when multiple strategies fire (never stacks risk, never Martingale!)
const sSingle = lab.computeDynamicSize({ base: 100, cash: 100, entry: 100, stopPrice: 99, riskPct: 1, lev: 5, activeStrategiesCount: 1 });
const sMulti = lab.computeDynamicSize({ base: 100, cash: 100, entry: 100, stopPrice: 99, riskPct: 1, lev: 5, activeStrategiesCount: 4 });
assert.ok(sMulti.riskUsdt <= sSingle.riskUsdt / 4 + 1e-9);
assert.ok(sMulti.margin < sSingle.margin);

// 4. Parallel simulation keeps independent journals & capped risk
const par = lab.runParallelSimulation(bars, d, atrSeries, ['TREND_FOLLOWING', 'BREAKOUT', 'PULLBACK', 'MEAN_REVERSION', 'MOMENTUM'], {
  adaptive: adapt,
  useAdaptive: true,
  riskPct: 1.0,
});
assert.equal(par.strategies.length, 5);
assert.equal(par.riskSplitFactor, 5);
for (const s of par.strategies) {
  assert.ok(Array.isArray(s.journal));
  assert.equal(typeof s.sharpeRatio, 'number');
  assert.equal(typeof s.sortinoRatio, 'number');
  assert.equal(typeof s.recoveryFactor, 'number');
  assert.equal(typeof s.maxLossStreak, 'number');
  assert.equal(typeof s.liquidations, 'number');
}

// 5. EMERGENCY_STOP works even AFTER 48h expiry, forces lock release, bumps fencing token, logs EMERGENCY_STOP
const now = Date.now();
const rawToken = 'tok_emergency_test_9876543210';
const expiredAt = now - AUTH_MAX_AGE_MS - 120_000;
const logs = [];
let botState = {
  ...defaultBotLock(now),
  state: 'RUNNING',
  ownerSessionId: 'other-session-xyz',
  fencingToken: 7,
  execId: 'exec-in-flight',
};
const memStorage = {
  async init() {},
  getInfo() { return { backend: 'memory-test', connected: true, runtimeMode: 'SERVER_IN_PROCESS', label: 'Test' }; },
  async getSessionByTokenHash(hash) {
    if (hash !== hashToken(rawToken)) return null;
    return {
      sessionId: 'sess-expired',
      email: 'owner@test.local',
      deviceLabel: 'Mobile Owner',
      lastVerifiedLoginAt: expiredAt,
      revokedAt: null,
    };
  },
  async touchSession() {},
  async getBotLock() { return structuredClone(botState); },
  async applyBotAction({ action, force }) {
    assert.equal(action, 'STOP');
    assert.equal(force, true);
    botState = { ...botState, state: 'STOPPED', ownerSessionId: null, execId: null, fencingToken: botState.fencingToken + 1 };
    return { ok: true, bot: structuredClone(botState) };
  },
  async appendLog(category, title, detail, level, ts) {
    logs.push({ category, title, detail, level, ts });
  },
};

const botHandler = createBotHandler({ storage: memStorage, botEngine: { async runTick() { return { ok: true }; } }, now: () => now });
const req = Readable.from(['{}']);
req.method = 'POST';
req.url = '/api/bot?action=emergency-stop';
req.body = {};
req.headers = {
  'content-type': 'application/json',
  [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
  cookie: `nexo_session=${rawToken}`,
};
let statusCode = 200;
let data = {};
const res = {
  statusCode: 200,
  setHeader() {},
  status(c) { this.statusCode = c; statusCode = c; return this; },
  json(p) { statusCode = this.statusCode; data = p; return this; },
  end(chunk) { statusCode = this.statusCode; data = chunk ? JSON.parse(String(chunk)) : {}; },
};
await botHandler(req, res);
assert.equal(statusCode, 200);
assert.equal(data.ok, true);
assert.equal(data.bot.state, 'STOPPED');
assert.equal(data.bot.ownerSessionId, null);
assert.equal(data.bot.fencingToken, 8);
assert.ok(logs.some((l) => /EMERGENCY STOP/.test(l.title)));

// 6. Hard safety invariants
assert.equal(PAPER_ONLY, true);
assert.equal(LIVE_TRADING_ENABLED, false);
assert.equal(APP_VERSION, '10.0.0');
assert.equal(adapt.ENABLE_SMART_HEDGE_DEFAULT, false);
const stratLabSrc = fs.readFileSync('public/strategy-lab.js', 'utf8');
assert.equal(/\.innerHTML\b/.test(stratLabSrc), false);
const apiFiles = fs.readdirSync('api').filter((f) => f.endsWith('.js')).sort();
assert.deepEqual(apiFiles, ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);

console.log('V5.9.3 FINAL INTELLIGENCE & EMERGENCY STOP TESTS PASSED');
