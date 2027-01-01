import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../public');

function loadLibs() {
  const ctx = vm.createContext({ Math, Number, Date, Array, Map, Set, Object, isFinite });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  for (const file of ['indicators.js', 'fibonacci.js', 'protection.js', 'adaptive-risk.js', 'strategy-lab.js']) {
    const code = fs.readFileSync(path.join(publicDir, file), 'utf-8');
    vm.runInContext(code, ctx, { filename: file });
  }
  return {
    ind: ctx.NexoIndicators,
    fib: ctx.NexoFibonacci,
    prot: ctx.NexoProtection,
    adapt: ctx.NexoAdaptiveRisk,
    lab: ctx.NexoStrategyLab,
  };
}

async function fetchBitgetClosedCandles(symbol, granularity = '15m', pages = 8) {
  const stepMs = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1H': 3_600_000 }[granularity] || 900_000;
  const now = Date.now();
  let endTime = Math.floor(now / stepMs) * stepMs;
  const merged = new Map();

  for (let p = 0; p < pages; p++) {
    const url = new URL('https://api.bitget.com/api/v2/mix/market/candles');
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('productType', 'USDT-FUTURES');
    url.searchParams.set('granularity', granularity);
    url.searchParams.set('limit', '200');
    url.searchParams.set('endTime', String(endTime));

    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) throw new Error(`Bitget HTTP ${res.status} (${symbol} ${granularity})`);
    const json = await res.json();
    if (json.code !== '00000' || !Array.isArray(json.data) || !json.data.length) break;

    const batch = json.data
      .map((x) => ({
        t: Number(x[0]),
        o: Number(x[1]),
        h: Number(x[2]),
        l: Number(x[3]),
        c: Number(x[4]),
        v: Number(x[5]),
      }))
      .filter((b) => Number.isFinite(b.t) && b.l > 0 && b.t + stepMs <= now);
    if (!batch.length) break;
    for (const b of batch) merged.set(b.t, b);
    const oldest = Math.min(...batch.map((b) => b.t));
    if (oldest >= endTime) break;
    endTime = oldest - 1;
  }

  return [...merged.values()].sort((a, b) => a.t - b.t);
}

// Conservative replay for active BOT V5.9.2 baseline (unchanged production strategy)
function runV592Baseline(bars, d, libs, opts = {}) {
  const base = opts.base ?? 100;
  const margin = opts.margin ?? 10;
  const lev = opts.lev ?? 5;
  const feeRate = opts.fee ?? 0.0006;
  const slip = opts.slip ?? 0.0002;
  const spread = opts.spread ?? 0.0001;
  const fundingPer8h = opts.funding ?? 0.0001;
  const slPct = opts.sl ?? 0.004;
  const tpPct = opts.tp ?? 0.006;
  const stepMs = opts.stepMs ?? 900_000;
  const startIdx = Math.max(201, opts.startIdx ?? 201);
  const endIdx = Math.min(bars.length - 2, opts.endIdx ?? bars.length - 2);
  const execCost = slip + spread / 2;

  let cash = base;
  let peak = base;
  let maxDd = 0;
  let totalFees = 0;
  let totalFunding = 0;
  let totalSlippage = 0;
  let liquidations = 0;
  let pos = null;
  const trades = [];

  const closePart = (rawPx, qty, reason, ts, isLiq = false) => {
    const fill = pos.side === 1 ? rawPx * (1 - execCost) : rawPx * (1 + execCost);
    const slipCost = Math.abs(fill - rawPx) * qty;
    const fee = fill * qty * feeRate;
    const pnl = (fill - pos.entry) * qty * pos.side - fee;
    cash += pnl;
    totalFees += fee;
    totalSlippage += slipCost;
    pos.real += pnl;
    pos.qty -= qty;
    if (isLiq) liquidations++;
    if (pos.qty <= 1e-9) {
      trades.push({ net: pos.real, reason, ts });
      pos = null;
    }
    if (cash > peak) peak = cash;
    const dd = peak > 0 ? ((peak - cash) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  };

  for (let i = startIdx; i <= endIdx; i++) {
    const b = bars[i];
    const next = bars[i + 1];
    if (pos) {
      if (Math.floor(b.t / 28_800_000) > Math.floor((b.t - stepMs) / 28_800_000)) {
        const fCost = pos.qty * b.o * fundingPer8h;
        cash -= fCost;
        pos.real -= fCost;
        totalFunding += fCost;
      }
      const liqPrice = pos.side === 1
        ? pos.entry * (1 - 1 / lev + 0.005)
        : pos.entry * (1 + 1 / lev - 0.005);
      if ((pos.side === 1 && b.l <= liqPrice) || (pos.side === -1 && b.h >= liqPrice)) {
        closePart(liqPrice, pos.qty, 'LIQUIDATION', b.t, true);
        continue;
      }
      if (pos.side === 1 ? b.l <= pos.stop : b.h >= pos.stop) {
        closePart(pos.stop, pos.qty, 'HARD STOP', b.t);
        continue;
      }
      const tp = pos.entry * (1 + pos.side * tpPct);
      if (pos.side === 1 ? b.h >= tp : b.l <= tp) {
        closePart(tp, pos.qty, 'TAKE PROFIT', b.t);
      }
      continue;
    }
    const s = libs.prot.signal(bars.slice(Math.max(0, i - 250), i + 1), {
      ema5: d.ema5.slice(Math.max(0, i - 250), i + 1),
      ema20: d.ema20.slice(Math.max(0, i - 250), i + 1),
      ema89: d.ema89.slice(Math.max(0, i - 250), i + 1),
      ema200: d.ema200.slice(Math.max(0, i - 250), i + 1),
      rsi12: d.rsi12.slice(Math.max(0, i - 250), i + 1),
      hist: d.hist.slice(Math.max(0, i - 250), i + 1),
      st: { dir: d.st.dir.slice(Math.max(0, i - 250), i + 1) },
    });
    if (s.side !== 0) {
      const entry = s.side === 1 ? next.o * (1 + execCost) : next.o * (1 - execCost);
      const notional = Math.min(margin, Math.max(0, cash * 0.5)) * lev;
      if (notional < lev) continue;
      const qty = notional / entry;
      const fee = notional * feeRate;
      const slipCost = Math.abs(entry - next.o) * qty;
      cash -= fee;
      totalFees += fee;
      totalSlippage += slipCost;
      pos = {
        side: s.side,
        entry,
        qty,
        stop: entry * (1 - s.side * slPct),
        real: -fee,
      };
    }
  }
  return {
    strategyId: 'V592_BASELINE',
    ...libs.lab.summarizeTrades(trades, base, maxDd, totalFees, totalFunding, totalSlippage, liquidations, [], !!pos),
  };
}

function roundMetrics(m) {
  const r = (v, dec = 3) => (Number.isFinite(v) ? Number(v.toFixed(dec)) : null);
  return {
    strategyId: m.strategyId,
    useAdaptive: !!m.useAdaptive,
    trades: m.trades,
    winRate: r(m.winRate, 1),
    netProfit: r(m.netProfit, 3),
    netReturnPct: r(m.netReturnPct, 2),
    profitFactor: r(m.profitFactor, 2),
    expectancy: r(m.expectancy, 3),
    avgWin: r(m.avgWin, 3),
    avgLoss: r(m.avgLoss, 3),
    maxDrawdownPct: r(m.maxDrawdownPct, 2),
    sharpeRatio: r(m.sharpeRatio, 2),
    sortinoRatio: r(m.sortinoRatio, 2),
    recoveryFactor: r(m.recoveryFactor, 2),
    totalFees: r(m.totalFees, 3),
    totalFunding: r(m.totalFunding, 3),
    totalSlippage: r(m.totalSlippage, 3),
    maxLossStreak: m.maxLossStreak,
    liquidations: m.liquidations,
    openAtEnd: !!m.openAtEnd,
  };
}

async function main() {
  const libs = loadLibs();
  const targets = [
    { symbol: 'BTCUSDT', frame: '15m', pages: 8 },
    { symbol: 'ETHUSDT', frame: '15m', pages: 8 },
    { symbol: 'SOLUSDT', frame: '15m', pages: 8 },
    { symbol: 'ZECUSDT', frame: '15m', pages: 8 },
    { symbol: 'XRPUSDT', frame: '15m', pages: 8 },
    { symbol: 'BTCUSDT', frame: '1H', pages: 6 },
    { symbol: 'ZECUSDT', frame: '1H', pages: 6 },
  ];
  const stepMap = { '15m': 900_000, '1H': 3_600_000 };
  const researchStrategies = ['TREND_FOLLOWING', 'BREAKOUT', 'PULLBACK', 'MEAN_REVERSION', 'MOMENTUM'];
  const datasets = [];
  const errors = [];
  const experimentLog = [];

  for (const t of targets) {
    try {
      const bars = await fetchBitgetClosedCandles(t.symbol, t.frame, t.pages);
      if (bars.length < 350) {
        errors.push({ ...t, reason: `Insufficient bars (${bars.length})` });
        continue;
      }
      const stepMs = stepMap[t.frame];
      const d = libs.ind.compute(bars);
      const atrSeries = libs.adapt.computeATR(bars, 14);
      const n = bars.length;

      // Strict Walk-Forward Split: 60% train / 20% val / 20% final holdout (out-of-sample, untouched).
      const trainEnd = Math.floor(n * 0.6);
      const valEnd = Math.floor(n * 0.8);
      const baseOpts = { stepMs, base: 100, lev: 5, fee: 0.0006, slip: 0.0002, spread: 0.0001, funding: 0.0001, adaptive: libs.adapt };

      const fullV592 = roundMetrics(runV592Baseline(bars, d, libs, baseOpts));
      const holdoutV592 = roundMetrics(runV592Baseline(bars, d, libs, { ...baseOpts, startIdx: valEnd + 1 }));

      const strategies = [];
      for (const sid of researchStrategies) {
        const fixedFull = libs.lab.runStrategyReplay(bars, d, atrSeries, sid, { ...baseOpts, useAdaptive: false });
        const adaptFull = libs.lab.runStrategyReplay(bars, d, atrSeries, sid, { ...baseOpts, useAdaptive: true });
        const adaptTrain = libs.lab.runStrategyReplay(bars, d, atrSeries, sid, { ...baseOpts, useAdaptive: true, startIdx: 201, endIdx: trainEnd });
        const adaptVal = libs.lab.runStrategyReplay(bars, d, atrSeries, sid, { ...baseOpts, useAdaptive: true, startIdx: trainEnd + 1, endIdx: valEnd });
        const adaptHoldout = libs.lab.runStrategyReplay(bars, d, atrSeries, sid, { ...baseOpts, useAdaptive: true, startIdx: valEnd + 1 });

        strategies.push({
          strategyId: sid,
          fullFixed: roundMetrics(fixedFull),
          fullAdaptive: roundMetrics(adaptFull),
          walkForward: {
            train: roundMetrics(adaptTrain),
            validation: roundMetrics(adaptVal),
            finalHoldoutOOS: roundMetrics(adaptHoldout),
          },
          byRegime: adaptFull.byRegime,
        });

        experimentLog.push({
          symbol: t.symbol,
          frame: t.frame,
          strategyId: sid,
          mode: 'adaptive_atr_1.6_tp2.0',
          oosNet: roundMetrics(adaptHoldout).netProfit,
          oosPF: roundMetrics(adaptHoldout).profitFactor,
          oosDD: roundMetrics(adaptHoldout).maxDrawdownPct,
        });
      }

      // Cost sensitivity stress test (1.0x, 1.5x, 2.0x fees+slippage) on best validation strategy (no holdout peeking!)
      const bestVal = [...strategies].sort((a, b) => b.walkForward.validation.netProfit - a.walkForward.validation.netProfit)[0];
      const costSensitivity = [1.0, 1.5, 2.0].map((mult) => {
        const m = libs.lab.runStrategyReplay(bars, d, atrSeries, bestVal.strategyId, {
          ...baseOpts,
          fee: 0.0006 * mult,
          slip: 0.0002 * mult,
          spread: 0.0001 * mult,
          useAdaptive: true,
        });
        return { costMult: mult, strategyId: bestVal.strategyId, ...roundMetrics(m) };
      });

      datasets.push({
        symbol: t.symbol,
        frame: t.frame,
        bars: n,
        range: { from: new Date(bars[0].t).toISOString(), to: new Date(bars[n - 1].t).toISOString() },
        splitIndices: { trainStart: 201, trainEnd, valStart: trainEnd + 1, valEnd, holdoutStart: valEnd + 1, holdoutEnd: n - 2 },
        v592Baseline: { full: fullV592, finalHoldoutOOS: holdoutV592 },
        strategies,
        costSensitivity,
      });
    } catch (err) {
      errors.push({ ...t, reason: err.message });
    }
  }

  // Aggregate strategy scorecard across all fetched datasets (final untouched OOS holdout!)
  const scorecard = researchStrategies.map((sid) => {
    let oosTrades = 0;
    let oosNet = 0;
    let oosFees = 0;
    let oosMaxDd = 0;
    let positiveDatasets = 0;
    let totalDatasets = 0;
    for (const ds of datasets) {
      const s = ds.strategies.find((x) => x.strategyId === sid);
      if (!s) continue;
      totalDatasets++;
      const h = s.walkForward.finalHoldoutOOS;
      oosTrades += h.trades;
      oosNet += h.netProfit ?? 0;
      oosFees += h.totalFees ?? 0;
      if ((h.maxDrawdownPct ?? 0) > oosMaxDd) oosMaxDd = h.maxDrawdownPct ?? 0;
      if ((h.netProfit ?? 0) > 0) positiveDatasets++;
    }
    return {
      strategyId: sid,
      datasetsTested: totalDatasets,
      positiveOOSDatasets: positiveDatasets,
      oosTrades,
      oosTotalNetProfit: Number(oosNet.toFixed(3)),
      oosTotalFees: Number(oosFees.toFixed(3)),
      worstOOSDrawdownPct: Number(oosMaxDd.toFixed(2)),
    };
  });

  const report = {
    ok: datasets.length > 0,
    generatedAt: new Date().toISOString(),
    source: 'bitget-v2-public-candles',
    orderFlowNote: 'ORDER_FLOW strategy requires live Bitget orderbook/fills snapshots (not available retroactively via candles); returns HOLD on OHLCV-only replay (zero fabricated data).',
    hedgeNote: 'Smart Hedging remains OFF by default pending live paper-trading validation.',
    criteriaNote: 'Mục tiêu nghiên cứu đề xuất: Net > 0 ngoài mẫu, PF >= 1.3, DD trong ngưỡng bảo vệ vốn. Không phải cam kết lợi nhuận.',
    datasetsCount: datasets.length,
    errors,
    scorecard,
    datasets,
    experimentCount: experimentLog.length,
  };

  const outPath = path.resolve(__dirname, 'backtest-v593-report.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: report.ok, datasetsCount: datasets.length, errors, scorecard, savedTo: 'scripts/backtest-v593-report.json' }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
