'use strict';
(function (root) {
  // NEXO V5.9.3 — Profit Intelligence & Multi-Strategy Research Engine.
  // Pure deterministic quantitative module (browser + Node).
  // Research-only: NEVER mutates active BOT V5.9.2 strategy or enables live trading.
  // Zero fabricated Order Flow: ORDER_FLOW returns HOLD when live book/fills snapshot is absent.

  const STRATEGY_IDS = [
    'TREND_FOLLOWING',
    'BREAKOUT',
    'PULLBACK',
    'MEAN_REVERSION',
    'MOMENTUM',
    'ORDER_FLOW',
  ];

  const REGIME_STRATEGY_MAP = {
    UPTREND: ['TREND_FOLLOWING', 'PULLBACK', 'MOMENTUM', 'BREAKOUT', 'ORDER_FLOW'],
    DOWNTREND: ['TREND_FOLLOWING', 'PULLBACK', 'MOMENTUM', 'BREAKOUT', 'ORDER_FLOW'],
    SIDEWAYS: ['MEAN_REVERSION', 'BREAKOUT', 'ORDER_FLOW'],
    REVERSAL: ['PULLBACK', 'MOMENTUM', 'ORDER_FLOW'],
    UNKNOWN: [],
  };

  const isFin = Number.isFinite;

  function detectMarketRegime(bars, d, i, atrSeries = null) {
    if (!bars || !d || i < 200 || i >= bars.length) {
      return { regime: 'UNKNOWN', label: 'Chưa đủ 200 nến', bias: 0, volatility: 'UNKNOWN' };
    }
    const c = bars[i].c;
    const e20 = d.ema20[i];
    const e89 = d.ema89[i];
    const e200 = d.ema200[i];
    const stDir = d.st.dir[i];
    const prevStDir = d.st.dir[i - 1];
    const flip = d.st.flips[i];
    const atr = atrSeries ? atrSeries[i] : null;
    const atrPct = isFin(atr) && c > 0 ? atr / c : null;
    const volatility = !isFin(atrPct) ? 'UNKNOWN' : atrPct < 0.004 ? 'LOW_VOL' : atrPct <= 0.012 ? 'NORMAL_VOL' : 'HIGH_VOL';

    if (![c, e20, e89, e200].every(isFin) || c <= 0) {
      return { regime: 'UNKNOWN', label: 'Chỉ báo chưa hội tụ', bias: 0, volatility };
    }
    if (flip !== 0 || (prevStDir && stDir && prevStDir !== stDir)) {
      return {
        regime: 'REVERSAL',
        label: stDir === 1 ? 'Đảo chiều tăng' : 'Đảo chiều giảm',
        bias: stDir,
        volatility,
      };
    }
    const spreadPct = Math.abs(e89 - e200) / c;
    if (spreadPct < 0.0022 && Math.abs(c - e89) / c < 0.004) {
      return { regime: 'SIDEWAYS', label: 'Đi ngang / tích lũy', bias: 0, volatility };
    }
    if (c > e89 && e89 >= e200 && stDir === 1) {
      return { regime: 'UPTREND', label: 'Xu hướng tăng', bias: 1, volatility };
    }
    if (c < e89 && e89 <= e200 && stDir === -1) {
      return { regime: 'DOWNTREND', label: 'Xu hướng giảm', bias: -1, volatility };
    }
    return { regime: 'SIDEWAYS', label: 'Biến động không rõ hướng', bias: 0, volatility };
  }

  function donchianChannel(bars, i, lookback = 20) {
    if (!bars || i < lookback) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i - lookback; k < i; k++) {
      if (bars[k].h > hi) hi = bars[k].h;
      if (bars[k].l < lo) lo = bars[k].l;
    }
    return isFin(hi) && isFin(lo) && hi > lo ? { hi, lo } : null;
  }

  // Evaluate a single strategy strictly using closed data bars[0..i] (zero look-ahead).
  function evaluateStrategy(strategyId, ctx) {
    const { bars, d, i, atrSeries = null, orderFlow = null, params = {} } = ctx;
    if (!bars || !d || i < 200 || i >= bars.length) {
      return { strategyId, side: 0, score: 0, reason: 'Thiếu dữ liệu nến đóng.' };
    }
    const b = bars[i];
    const prev = bars[i - 1];
    const c = b.c;
    const e5 = d.ema5[i];
    const e20 = d.ema20[i];
    const e89 = d.ema89[i];
    const e200 = d.ema200[i];
    const rsi = d.rsi12[i];
    const mfi = d.mfi[i];
    const hist = d.hist[i];
    const prevHist = d.hist[i - 1];
    const stDir = d.st.dir[i];
    const vol = d.v[i];
    const vol10 = d.vol10[i];
    const atr = atrSeries ? atrSeries[i] : null;
    const hasVol = isFin(vol) && isFin(vol10) && vol10 > 0;
    const volRatio = hasVol ? vol / vol10 : null;
    const regimeInfo = ctx.regimeInfo || detectMarketRegime(bars, d, i, atrSeries);

    if (strategyId === 'TREND_FOLLOWING') {
      if (![c, e20, e89, e200, rsi].every(isFin)) return { strategyId, side: 0, score: 0, reason: 'Thiếu EMA/RSI.' };
      const useVolFilter = params.useVolume !== false;
      const volOk = !useVolFilter || !hasVol || volRatio >= (params.minVolRatio ?? 0.75);
      const longOk = e20 > e89 && e89 > e200 && c > e20 && stDir === 1 && rsi >= 48 && rsi <= 72 && volOk;
      const shortOk = e20 < e89 && e89 < e200 && c < e20 && stDir === -1 && rsi >= 28 && rsi <= 52 && volOk;
      if (longOk) return { strategyId, side: 1, score: 0.78, reason: 'EMA20>89>200 + Supertrend tăng' };
      if (shortOk) return { strategyId, side: -1, score: 0.78, reason: 'EMA20<89<200 + Supertrend giảm' };
      return { strategyId, side: 0, score: 0, reason: 'Chưa đủ cấu trúc xu hướng.' };
    }

    if (strategyId === 'BREAKOUT') {
      const ch = donchianChannel(bars, i, params.lookback ?? 20);
      if (!ch || !isFin(atr) || atr <= 0) return { strategyId, side: 0, score: 0, reason: 'Thiếu Donchian/ATR.' };
      const volBoost = !hasVol || volRatio >= (params.minVolRatio ?? 1.25);
      if (c > ch.hi && volBoost && (!params.requireTrend || stDir === 1)) {
        return { strategyId, side: 1, score: 0.72, reason: `Phá vỡ đỉnh ${params.lookback ?? 20} nến + Vol` };
      }
      if (c < ch.lo && volBoost && (!params.requireTrend || stDir === -1)) {
        return { strategyId, side: -1, score: 0.72, reason: `Phá vỡ đáy ${params.lookback ?? 20} nến + Vol` };
      }
      return { strategyId, side: 0, score: 0, reason: 'Chưa phá vỡ vùng giá.' };
    }

    if (strategyId === 'PULLBACK') {
      if (![c, e20, e89, e200, rsi].every(isFin)) return { strategyId, side: 0, score: 0, reason: 'Thiếu EMA/RSI.' };
      const distE20 = Math.abs(b.l - e20) / c;
      const distE20Short = Math.abs(b.h - e20) / c;
      const upTrend = e89 > e200 && c > e89 && stDir === 1;
      const downTrend = e89 < e200 && c < e89 && stDir === -1;
      if (upTrend && distE20 <= 0.004 && c > b.o && c >= e20 && rsi >= 40 && rsi <= 62 && (!isFin(mfi) || mfi <= 68)) {
        return { strategyId, side: 1, score: 0.76, reason: 'Pullback EMA20 thuận xu hướng tăng' };
      }
      if (downTrend && distE20Short <= 0.004 && c < b.o && c <= e20 && rsi >= 38 && rsi <= 60 && (!isFin(mfi) || mfi >= 32)) {
        return { strategyId, side: -1, score: 0.76, reason: 'Pullback EMA20 thuận xu hướng giảm' };
      }
      return { strategyId, side: 0, score: 0, reason: 'Chưa có nhịp hồi xác nhận.' };
    }

    if (strategyId === 'MEAN_REVERSION') {
      if (![c, e20, rsi].every(isFin)) return { strategyId, side: 0, score: 0, reason: 'Thiếu RSI/EMA20.' };
      if (params.onlySideways !== false && regimeInfo.regime !== 'SIDEWAYS') {
        return { strategyId, side: 0, score: 0, reason: 'Mean Reversion chỉ kích hoạt khi đi ngang.' };
      }
      const stretch = (c - e20) / e20;
      const rsiOs = params.rsiOs ?? 34;
      const rsiOb = params.rsiOb ?? 66;
      const mfiOkLong = !isFin(mfi) || mfi <= 38;
      const mfiOkShort = !isFin(mfi) || mfi >= 62;
      if (stretch <= -(params.minStretch ?? 0.004) && rsi <= rsiOs && c > b.o && mfiOkLong) {
        return { strategyId, side: 1, score: 0.65, reason: 'Quá bán hồi về EMA20 trong vùng đi ngang' };
      }
      if (stretch >= (params.minStretch ?? 0.004) && rsi >= rsiOb && c < b.o && mfiOkShort) {
        return { strategyId, side: -1, score: 0.65, reason: 'Quá mua hồi về EMA20 trong vùng đi ngang' };
      }
      return { strategyId, side: 0, score: 0, reason: 'Chưa có phân kỳ quá mua/quá bán.' };
    }

    if (strategyId === 'MOMENTUM') {
      if (![e5, e20, hist, prevHist, rsi].every(isFin)) return { strategyId, side: 0, score: 0, reason: 'Thiếu MACD/EMA.' };
      const macdAccelUp = hist > 0 && hist > prevHist && prevHist <= 0;
      const macdAccelDown = hist < 0 && hist < prevHist && prevHist >= 0;
      const volOk = !hasVol || volRatio >= (params.minVolRatio ?? 0.9);
      if ((macdAccelUp || (e5 > e20 && d.ema5[i - 1] <= d.ema20[i - 1])) && hist > 0 && rsi >= 50 && rsi <= 70 && volOk && c >= prev.c) {
        return { strategyId, side: 1, score: 0.7, reason: 'Xung lượng MACD/EMA5-20 tăng' };
      }
      if ((macdAccelDown || (e5 < e20 && d.ema5[i - 1] >= d.ema20[i - 1])) && hist < 0 && rsi >= 30 && rsi <= 50 && volOk && c <= prev.c) {
        return { strategyId, side: -1, score: 0.7, reason: 'Xung lượng MACD/EMA5-20 giảm' };
      }
      return { strategyId, side: 0, score: 0, reason: 'Chưa có bùng nổ xung lượng.' };
    }

    if (strategyId === 'ORDER_FLOW') {
      // Strictly requires observed real Bitget Order Flow snapshot (never fabricates from OHLCV!).
      if (!orderFlow || orderFlow.observed !== true) {
        return { strategyId, side: 0, score: 0, unavailable: true, reason: 'Chưa có dữ liệu Order Book/Fills thật (không giả lập).' };
      }
      const buyRatio = Number(orderFlow.buyRatio);
      const delta = Number(orderFlow.volumeDelta);
      const cvdSlope = Number(orderFlow.cvdSlope ?? 0);
      if (isFin(buyRatio) && isFin(delta)) {
        if (buyRatio >= 0.6 && delta > 0 && cvdSlope >= 0) {
          return { strategyId, side: 1, score: 0.74, reason: `Order Flow mua áp đảo (${(buyRatio * 100).toFixed(1)}%)` };
        }
        if (buyRatio <= 0.4 && delta < 0 && cvdSlope <= 0) {
          return { strategyId, side: -1, score: 0.74, reason: `Order Flow bán áp đảo (${((1 - buyRatio) * 100).toFixed(1)}%)` };
        }
      }
      return { strategyId, side: 0, score: 0, reason: 'Order Flow cân bằng.' };
    }

    return { strategyId, side: 0, score: 0, reason: 'Chiến lược không hợp lệ.' };
  }

  // Dynamic position sizing — strictly NO Martingale, NO leverage bump after losses.
  function computeDynamicSize({ base, cash, entry, stopPrice, riskPct = 0.5, lev = 5, fee = 0.0006, slip = 0.0002, maxMarginPct = 0.25, activeStrategiesCount = 1 }) {
    const equity = Math.max(0, Math.min(Number(cash) || 0, (Number(base) || 0) * 5));
    const distPct = entry > 0 && isFin(stopPrice) ? Math.abs(entry - stopPrice) / entry : 0.004;
    if (equity <= 0 || distPct <= 0) return { margin: 0, notional: 0, qty: 0, riskUsdt: 0 };
    // Never increase total portfolio risk when multiple strategies fire together!
    const split = Math.max(1, Math.floor(activeStrategiesCount) || 1);
    const riskUsdt = (equity * (Math.max(0.1, Math.min(2, Number(riskPct) || 0.5)) / 100)) / split;
    const perNotionalLoss = distPct + 2 * fee + 2 * slip;
    const targetNotional = perNotionalLoss > 0 ? riskUsdt / perNotionalLoss : 0;
    const safeLev = Math.max(1, Math.min(30, Number(lev) || 5));
    const maxMargin = (equity * maxMarginPct) / split;
    const margin = Math.min(maxMargin, targetNotional / safeLev);
    const notional = margin * safeLev;
    return {
      margin: margin >= 1 ? margin : 0,
      notional: margin >= 1 ? notional : 0,
      qty: margin >= 1 && entry > 0 ? notional / entry : 0,
      riskUsdt,
      split,
    };
  }

  function summarizeTrades(trades, base, maxDdPct, totalFees, totalFunding, totalSlippage, liquidations, equityReturns = [], openAtEnd = false) {
    const wins = trades.filter((t) => t.net > 0);
    const losses = trades.filter((t) => t.net < 0);
    const grossWin = wins.reduce((s, t) => s + t.net, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.net, 0));
    const netProfit = trades.reduce((s, t) => s + t.net, 0);
    const avgWin = wins.length ? grossWin / wins.length : 0;
    const avgLoss = losses.length ? -(grossLoss / losses.length) : 0;
    const expectancy = trades.length ? netProfit / trades.length : 0;
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 999 : 0;
    const winRate = trades.length ? (wins.length / trades.length) * 100 : null;

    let maxLossStreak = 0;
    let curStreak = 0;
    for (const t of trades) {
      if (t.net < 0) {
        curStreak++;
        if (curStreak > maxLossStreak) maxLossStreak = curStreak;
      } else {
        curStreak = 0;
      }
    }

    // Per-trade Sharpe & Sortino (dimensionless research metrics, zero annualization inflation).
    const mean = trades.length ? expectancy / base : 0;
    const variance = trades.length > 1
      ? trades.reduce((s, t) => s + (t.net / base - mean) ** 2, 0) / (trades.length - 1)
      : 0;
    const std = Math.sqrt(variance);
    const downsideVar = trades.length > 1
      ? trades.reduce((s, t) => {
          const r = t.net / base;
          return r < 0 ? s + r * r : s;
        }, 0) / trades.length
      : 0;
    const downsideStd = Math.sqrt(downsideVar);
    const sharpe = std > 0 ? (mean / std) * Math.sqrt(Math.max(1, trades.length)) : 0;
    const sortino = downsideStd > 0 ? (mean / downsideStd) * Math.sqrt(Math.max(1, trades.length)) : 0;
    const recoveryFactor = maxDdPct > 0 ? ((netProfit / base) * 100) / maxDdPct : netProfit > 0 ? 999 : 0;

    return {
      trades: trades.length,
      winRate,
      netProfit,
      netReturnPct: base > 0 ? (netProfit / base) * 100 : 0,
      profitFactor,
      expectancy,
      avgWin,
      avgLoss,
      maxDrawdownPct: maxDdPct,
      sharpeRatio: sharpe,
      sortinoRatio: sortino,
      recoveryFactor,
      totalFees,
      totalFunding,
      totalSlippage,
      maxLossStreak,
      liquidations,
      openAtEnd,
    };
  }

  // Run one strategy replay conservatively on strictly closed bars[startIdx..endIdx].
  // Next-candle open entry, stop-first ambiguity, fees + spread/slippage + 8h funding + liquidation check.
  function runStrategyReplay(bars, d, atrSeries, strategyId, opts = {}) {
    const base = opts.base ?? 100;
    const lev = opts.lev ?? 5;
    const feeRate = opts.fee ?? 0.0006;
    const slip = opts.slip ?? 0.0002;
    const spread = opts.spread ?? 0.0001;
    const fundingPer8h = opts.funding ?? 0.0001;
    const stepMs = opts.stepMs ?? 900_000;
    const slPct = opts.sl ?? 0.006;
    const tpMult = opts.tpMult ?? 2.0;
    const riskPct = opts.riskPct ?? 0.75;
    const cooldownBars = opts.cooldownBars ?? 2;
    const startIdx = Math.max(201, opts.startIdx ?? 201);
    const endIdx = Math.min(bars.length - 2, opts.endIdx ?? bars.length - 2);
    const adaptive = opts.adaptive || null;
    const useAdaptive = !!opts.useAdaptive && !!adaptive;
    const sharedRiskSplit = Math.max(1, opts.sharedRiskSplit ?? 1);
    const maintRate = 0.005;

    let cash = base;
    let peak = base;
    let maxDd = 0;
    let totalFees = 0;
    let totalFunding = 0;
    let totalSlippage = 0;
    let liquidations = 0;
    let pos = null;
    let lastExitIdx = -999;
    const trades = [];
    const byRegime = {};

    const recordTrade = (t) => {
      trades.push(t);
      const r = t.regime || 'UNKNOWN';
      if (!byRegime[r]) byRegime[r] = { trades: 0, wins: 0, net: 0 };
      byRegime[r].trades++;
      if (t.net > 0) byRegime[r].wins++;
      byRegime[r].net += t.net;
    };

    const closePart = (rawPx, qty, reason, ts, isLiq = false) => {
      const execCost = slip + spread / 2;
      const fill = pos.side === 1 ? rawPx * (1 - execCost) : rawPx * (1 + execCost);
      const slipCost = Math.abs(fill - rawPx) * qty;
      const fee = fill * qty * feeRate;
      const pnl = (fill - pos.entry) * qty * pos.side - fee;
      cash += pnl;
      totalFees += fee;
      totalSlippage += slipCost;
      pos.real += pnl;
      pos.margin *= Math.max(0, 1 - qty / pos.qty);
      pos.qty -= qty;
      if (isLiq) liquidations++;
      if (pos.qty <= 1e-9) {
        recordTrade({ ts, side: pos.side, net: pos.real, reason, regime: pos.regime });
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

        // Liquidation estimate (isolated margin) checked before SL/TP
        const liqPrice = pos.side === 1
          ? pos.entry * (1 - (1 / lev) + maintRate)
          : pos.entry * (1 + (1 / lev) - maintRate);
        if ((pos.side === 1 && b.l <= liqPrice) || (pos.side === -1 && b.h >= liqPrice)) {
          closePart(liqPrice, pos.qty, 'LIQUIDATION', b.t, true);
          lastExitIdx = i;
          continue;
        }

        // Conservative stop-first check
        const hitStop = pos.side === 1 ? b.l <= pos.stop : b.h >= pos.stop;
        if (hitStop) {
          closePart(pos.stop, pos.qty, pos.stopType || 'HARD STOP', b.t, false);
          lastExitIdx = i;
          continue;
        }

        if (useAdaptive) {
          const volState = adaptive.classifyVolatility(isFin(atrSeries[i]) ? atrSeries[i] / b.c : null);
          const ev = adaptive.evaluateSmartExit({
            pos,
            exitPrice: b.c,
            atr: atrSeries[i],
            trendSignal: d.st.dir[i],
            volatility: volState,
            fee: feeRate,
            slip,
          });
          if (ev.nextStop != null) {
            pos.stop = adaptive.tightenStopOnly(pos.side, pos.stop, ev.nextStop);
            pos.stopType = ev.stopType;
          }
          if (ev.closeRatio >= 0.999) {
            closePart(b.c, pos.qty, ev.decision, b.t, false);
            lastExitIdx = i;
          } else if (ev.closeRatio > 0) {
            pos.stage = ev.nextStage ?? pos.stage + 1;
            closePart(b.c, pos.qty * ev.closeRatio, ev.decision, b.t, false);
          }
          continue;
        }

        // Fixed TP check for clean baseline comparison
        const hitTp = pos.side === 1 ? b.h >= pos.target : b.l <= pos.target;
        if (hitTp) {
          closePart(pos.target, pos.qty, 'TAKE PROFIT', b.t, false);
          lastExitIdx = i;
        }
        continue;
      }

      if (i - lastExitIdx < cooldownBars) continue;
      const regimeInfo = detectMarketRegime(bars, d, i, atrSeries);
      const sig = evaluateStrategy(strategyId, { bars, d, i, atrSeries, regimeInfo, params: opts.params || {} });
      if (!sig.side) continue;

      const execCost = slip + spread / 2;
      const entry = sig.side === 1 ? next.o * (1 + execCost) : next.o * (1 - execCost);
      const atr = atrSeries[i];
      const stopDistPct = useAdaptive && isFin(atr) && atr > 0
        ? Math.min(0.025, Math.max(0.003, (atr * (opts.atrMult ?? 1.6)) / entry))
        : slPct;
      const stop = entry * (1 - sig.side * stopDistPct);
      const target = entry * (1 + sig.side * stopDistPct * tpMult);

      const sizing = computeDynamicSize({
        base,
        cash,
        entry,
        stopPrice: stop,
        riskPct,
        lev,
        fee: feeRate,
        slip: execCost,
        activeStrategiesCount: sharedRiskSplit,
      });
      if (sizing.margin < 1 || sizing.qty <= 0) continue;

      const fee = sizing.notional * feeRate;
      const slipCost = Math.abs(entry - next.o) * sizing.qty;
      cash -= fee;
      totalFees += fee;
      totalSlippage += slipCost;

      pos = {
        side: sig.side,
        entry,
        qty: sizing.qty,
        total: sizing.qty,
        margin: sizing.margin,
        stage: 0,
        best: entry,
        stop,
        target,
        stopType: 'HARD_STOP',
        initialRiskPct: stopDistPct,
        real: -fee,
        regime: regimeInfo.regime,
        cfg: { fee: feeRate, sl: stopDistPct, tp: stopDistPct * tpMult * 0.5, lev },
      };
    }

    const summary = summarizeTrades(trades, base, maxDd, totalFees, totalFunding, totalSlippage, liquidations, [], !!pos);
    return {
      strategyId,
      useAdaptive,
      ...summary,
      byRegime,
      journal: trades.slice(-50),
    };
  }

  // Run multiple strategies in parallel with independent journals and capped combined risk.
  function runParallelSimulation(bars, d, atrSeries, strategyIds = STRATEGY_IDS, opts = {}) {
    const validIds = strategyIds.filter((id) => STRATEGY_IDS.includes(id));
    const sharedRiskSplit = Math.max(1, validIds.length);
    const results = validIds.map((id) =>
      runStrategyReplay(bars, d, atrSeries, id, { ...opts, sharedRiskSplit: opts.keepFullPerStrategyRisk ? 1 : sharedRiskSplit })
    );
    return {
      strategies: results,
      combinedRiskCapPct: opts.riskPct ?? 0.75,
      riskSplitFactor: opts.keepFullPerStrategyRisk ? 1 : sharedRiskSplit,
    };
  }

  root.NexoStrategyLab = {
    STRATEGY_IDS,
    REGIME_STRATEGY_MAP,
    detectMarketRegime,
    donchianChannel,
    evaluateStrategy,
    computeDynamicSize,
    summarizeTrades,
    runStrategyReplay,
    runParallelSimulation,
  };
})(typeof window === 'undefined' ? globalThis : window);
