import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createStorage } from '../api/_lib/storage.js';
import { createAuthHandler } from '../api/auth.js';
import { createSyncHandler } from '../api/sync.js';
import { AUTH_MAX_AGE_MS } from '../api/_lib/constants.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../public');

function loadBrowserLibs() {
  const ctx = vm.createContext({
    Math, Number, Date, Array, Map, Set, Object, isFinite,
    console,
    setTimeout,
    setInterval,
    clearInterval,
    window: null,
    document: { readyState: 'complete', getElementById: () => null, addEventListener: () => {}, createElement: () => ({}) },
    addEventListener: () => {},
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  for (const file of ['indicators.js', 'fibonacci.js', 'adaptive-risk.js', 'chart-trading.js']) {
    const code = fs.readFileSync(path.join(publicDir, file), 'utf-8');
    vm.runInContext(code, ctx, { filename: file });
  }
  return {
    ind: ctx.NexoIndicators,
    fib: ctx.NexoFibonacci,
    adapt: ctx.NexoAdaptiveRisk,
    ct: ctx.NexoChartTrading,
  };
}

function makeTrendBars(count = 240, stepMs = 900_000) {
  const bars = [];
  const start = 1_798_000_000_000;
  let price = 100;
  for (let i = 0; i < count; i++) {
    const drift = i < 120 ? 0.12 : 0.25;
    const wave = Math.sin(i * 0.35) * 0.15;
    const o = price;
    const c = price + drift + wave;
    bars.push({
      t: start + i * stepMs,
      o,
      h: Math.max(o, c) + 0.25,
      l: Math.min(o, c) - 0.2,
      c,
      v: 1500 + (i % 10) * 120,
    });
    price = c;
  }
  return bars;
}

function makeSidewaysBars(count = 240, stepMs = 900_000) {
  const bars = [];
  const start = 1_798_000_000_000;
  for (let i = 0; i < count; i++) {
    const c = 100 + Math.sin(i * 0.4) * 0.08;
    bars.push({ t: start + i * stepMs, o: c - 0.02, h: c + 0.1, l: c - 0.1, c, v: 900 });
  }
  return bars;
}

function mockReq({ method = 'GET', body = {}, headers = {}, action = null } = {}) {
  const normalized = {};
  for (const [k, v] of Object.entries(headers)) normalized[k.toLowerCase()] = v;
  return { method, url: '/', query: {}, body, params: {}, headers: normalized, secure: true, _nexoAction: action };
}

function mockRes() {
  let statusCode = 200;
  let payload = null;
  return {
    headersSent: false,
    setHeader() {},
    status(c) { statusCode = c; return this; },
    json(d) { payload = d; this.headersSent = true; return this; },
    get statusCode() { return statusCode; },
    get body() { return payload; },
  };
}

async function run() {
  const { ind, fib, adapt, ct } = loadBrowserLibs();

  // 1. Smart Entry: sideways returns HOLD, never forces trade
  {
    const sw = makeSidewaysBars(240);
    const swd = ind.compute(sw);
    const res = adapt.evaluateSmartEntry({ bars: sw, d: swd, baseMs: 900_000, indicatorsLib: ind, fibLib: fib });
    assert.equal(res.action, 'HOLD');
    assert.equal(res.side, 0);
  }

  // 2. Smart Entry: anti-reentry guard immediately after exit
  {
    const tb = makeTrendBars(240);
    const td = ind.compute(tb);
    const blocked = adapt.evaluateSmartEntry({
      bars: tb,
      d: td,
      baseMs: 900_000,
      indicatorsLib: ind,
      fibLib: fib,
      lastExitBar: tb.at(-1).t,
      cooldownBars: 1,
    });
    assert.equal(blocked.action, 'HOLD');
    assert.match(blocked.reason, /Chống tái vào lệnh/);
  }

  // 3. Adaptive Stop strict monotonicity (never loosens!)
  {
    assert.equal(adapt.tightenStopOnly(1, 99.0, 98.0), 99.0, 'LONG SL must never loosen down');
    assert.equal(adapt.tightenStopOnly(1, 99.0, 100.2), 100.2, 'LONG SL tightens up');
    assert.equal(adapt.tightenStopOnly(-1, 101.0, 102.0), 101.0, 'SHORT SL must never loosen up');
    assert.equal(adapt.tightenStopOnly(-1, 101.0, 99.8), 99.8, 'SHORT SL tightens down');
    const beLong = adapt.computeBreakEvenStop(1, 100, 0.0006, 0.0002);
    assert.ok(beLong > 100.1, 'fee-adjusted break-even must sit above entry for LONG');
  }

  // 4. Smart Exit: TP1 partial close + BREAK-EVEN transition + HARD STOP breach
  {
    const pos = { side: 1, entry: 100, stop: 99, stopType: 'HARD_STOP', stage: 0, best: 100, cfg: { fee: 0.0006, sl: 0.01, tp: 0.008 } };
    const tp1 = adapt.evaluateSmartExit({ pos, exitPrice: 100.9, atr: 0.4, trendSignal: 1 });
    assert.equal(tp1.decision, 'TAKE PROFIT');
    assert.equal(tp1.closeRatio, 0.3);
    assert.equal(tp1.stopType, 'BREAK_EVEN');
    assert.ok(tp1.nextStop > 100);

    const riskExit = adapt.evaluateSmartExit({ pos, exitPrice: 99.5, riskLimitHit: true });
    assert.equal(riskExit.decision, 'HARD STOP');
    assert.equal(riskExit.closeRatio, 1);
  }

  // 5. Smart Hedging defaults to OFF & compares 3 options
  {
    assert.equal(adapt.ENABLE_SMART_HEDGE_DEFAULT, false);
    const h = adapt.evaluateHedgeOptions({
      pos: { side: 1, entry: 100, qty: 1, stop: 98, cfg: { lev: 5 } },
      markPrice: 99,
      freeCash: 100,
      remainingRiskBudget: 5,
      trendSignal: -1,
      volatility: 'HIGH_VOL',
    });
    assert.equal(h.options.length, 3);
    assert.equal(h.hedgeEnabled, false);
    assert.equal(h.recommended, 'PARTIAL CLOSE', 'prefers reducing exposure over hedge when hedging is OFF');
  }

  // 6. Capital Guard (streak / daily loss / drawdown)
  {
    const g = adapt.evaluateCapitalGuard({ base: 100, cash: 91, dailyPnl: -4, dailyLossLimitPct: 3, peakEquity: 100, maxDrawdownPct: 8, streak: 2, maxStreak: 2 });
    assert.equal(g.blocked, true);
    assert.equal(g.riskLevel, 'HIGH');
  }

  // 7. Candle Countdown formatting & multi-timeframe close math
  {
    assert.equal(ct.formatCountdown(9_000), '00:09');
    assert.equal(ct.formatCountdown(75_000), '01:15');
    assert.equal(ct.formatCountdown(3_661_000), '01:01:01');
    assert.equal(ct.formatCountdown(90_061_000), '1d 01:01:01');
    const sample = 1_798_719_123_456;
    for (const [frame, expectedStep] of [
      ['1m', 60_000], ['5m', 300_000], ['15m', 900_000], ['30m', 1_800_000],
      ['1H', 3_600_000], ['4H', 14_400_000], ['1D', 86_400_000], ['1W', 604_800_000],
    ]) {
      const closeAt = ct.candleCloseMs(frame, sample);
      assert.ok(closeAt > sample && closeAt - sample <= expectedStep, `${frame} countdown must stay within one candle`);
    }
  }

  // 7b. Smart Crosshair metrics (price vs market, distinct price % vs ROE % on margin, fees)
  {
    const noPos = ct.computeCrosshairMetrics({ price: 105, markPrice: 100 });
    assert.equal(noPos.hasPosition, false);
    assert.equal(Math.round(noPos.vsMarkPct * 100) / 100, 5);

    const longPos = { side: 1, entry: 100, qty: 0.5, margin: 10, source: 'Bot', cfg: { lev: 5, fee: 0.0006 } };
    const mLong = ct.computeCrosshairMetrics({ price: 102, markPrice: 101, pos: longPos });
    assert.equal(mLong.hasPosition, true);
    assert.equal(Math.round(mLong.priceMovePct * 100) / 100, 2); // +2% price move
    assert.ok(mLong.netPnlUsdt > 0.9 && mLong.netPnlUsdt < 1.0); // ~+1.00 gross minus round-trip fee
    assert.ok(mLong.roePct > 9 && mLong.roePct < 10); // ~+9.4% ROE on 10 USDT margin (distinct from 2% price move!)

    const mShortLoss = ct.computeCrosshairMetrics({ price: 102, markPrice: 101, pos: { ...longPos, side: -1 } });
    assert.ok(mShortLoss.netPnlUsdt < 0);
    assert.ok(mShortLoss.roePct < 0);
  }

  // 8. Server-side Interactive Chart Trading & Guardian API actions
  {
    let clock = 1_800_200_000_000;
    const now = () => clock;
    const storage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
    await storage.init();
    const authH = createAuthHandler({ storage, now });
    const syncH = createSyncHandler({ storage, now });

    const sRes = mockRes();
    await authH(
      mockReq({ method: 'POST', action: 'setup', body: { email: 'owner@nexo.local', password: 'StrongPassword#593' } }),
      sRes
    );
    const token = sRes.body.token;

    // Guardian mode update keeps hedgeEnabled OFF without explicit opt-in
    const gRes = mockRes();
    await syncH(
      mockReq({ method: 'POST', action: 'guardian-settings', headers: { authorization: `Bearer ${token}` }, body: { mode: 'advisory', hedgeEnabled: true } }),
      gRes
    );
    assert.equal(gRes.statusCode, 200);
    assert.equal(gRes.body.guardian.hedgeEnabled, false, 'hedge stays OFF without explicit acknowledgeHedgeResearch');

    // Place order from chart price
    const pRes = mockRes();
    await syncH(
      mockReq({
        method: 'POST',
        action: 'place-chart-order',
        headers: { authorization: `Bearer ${token}` },
        body: { side: 1, price: 100, margin: 10, lev: 5, stop: 99, target: 102 },
      }),
      pRes
    );
    assert.equal(pRes.statusCode, 200);
    assert.equal(pRes.body.position.stopType, 'HARD_STOP');

    // Adjust SL/TP on chart (tighten up to break-even)
    const aRes = mockRes();
    await syncH(
      mockReq({
        method: 'POST',
        action: 'adjust-protection',
        headers: { authorization: `Bearer ${token}` },
        body: { source: 'Thủ công', stop: 100.05, target: 103, currentPrice: 101 },
      }),
      aRes
    );
    assert.equal(aRes.statusCode, 200);
    assert.equal(aRes.body.position.stopType, 'BREAK_EVEN');

    // Partial close 50% from chart
    const cRes = mockRes();
    await syncH(
      mockReq({
        method: 'POST',
        action: 'partial-close',
        headers: { authorization: `Bearer ${token}` },
        body: { source: 'Thủ công', ratio: 0.5, price: 101.5 },
      }),
      cRes
    );
    assert.equal(cRes.statusCode, 200);
    assert.equal(cRes.body.event, 'PARTIAL CLOSE');
    assert.ok(cRes.body.realizedPnl > 0);

    // After 48h: disallow loosening SL and disallow opening new chart orders
    clock += AUTH_MAX_AGE_MS + 5_000;
    const loosenRes = mockRes();
    await syncH(
      mockReq({
        method: 'POST',
        action: 'adjust-protection',
        headers: { authorization: `Bearer ${token}` },
        body: { source: 'Thủ công', stop: 98.5, currentPrice: 101 },
      }),
      loosenRes
    );
    assert.equal(loosenRes.statusCode, 403);
    assert.equal(loosenRes.body.error, 'REAUTH_REQUIRED_48H');
  }

  // 9. Zero innerHTML in new V5.9.3 frontend modules
  for (const f of ['public/adaptive-risk.js', 'public/chart-trading.js']) {
    const code = fs.readFileSync(path.join(publicDir, '..', f), 'utf-8');
    assert.equal(/\.innerHTML\s*=/.test(code), false, `${f} must not use innerHTML`);
  }

  console.log('V5.9.3 AI Trading, Position Guardian, Interactive Chart Trading & Candle Countdown suite PASS');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
