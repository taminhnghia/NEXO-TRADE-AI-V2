'use strict';
(function (root) {
  // NEXO Trade AI V5.9.3 — Shared AI Trading & Position Guardian Engine.
  // Pure deterministic quantitative module (browser + Node).
  // No external API calls, no Martingale, no uncontrolled leverage.
  // Smart Hedging defaults to OFF until backtest & paper-trading acceptance.

  const ENABLE_SMART_HEDGE_DEFAULT = false;
  const STOP_TYPES = {
    HARD_STOP: 'HARD STOP',
    BREAK_EVEN: 'BREAK-EVEN STOP',
    TRAILING: 'TRAILING STOP',
  };
  const GUARDIAN_MODES = ['manual', 'advisory', 'auto'];
  const JOURNAL_EVENTS = [
    'BUY / LONG',
    'SELL / SHORT',
    'HOLD',
    'TAKE PROFIT',
    'PARTIAL CLOSE',
    'HARD STOP',
    'BREAK-EVEN STOP',
    'TRAILING STOP',
    'HEDGE',
    'UNHEDGE',
    'MANUAL CLOSE',
  ];

  const isFin = Number.isFinite;

  function computeATR(bars, period = 14) {
    const out = Array(bars.length).fill(null);
    if (!Array.isArray(bars) || bars.length < period) return out;
    let atr = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const prev = bars[i - 1];
      const tr = prev
        ? Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c))
        : b.h - b.l;
      if (!isFin(tr) || tr < 0) continue;
      if (i < period) {
        atr += tr / period;
        if (i === period - 1) out[i] = atr;
      } else {
        atr = (atr * (period - 1) + tr) / period;
        out[i] = atr;
      }
    }
    return out;
  }

  function classifyVolatility(atrPct) {
    if (!isFin(atrPct) || atrPct <= 0) return 'UNKNOWN';
    if (atrPct < 0.004) return 'LOW_VOL';
    if (atrPct <= 0.012) return 'NORMAL_VOL';
    return 'HIGH_VOL';
  }

  function detectRegime(bars, d, i) {
    if (!bars || !d || i < 1 || i >= bars.length) {
      return { regime: 'UNKNOWN', label: 'Chưa đủ dữ liệu', bias: 0 };
    }
    const c = bars[i].c;
    const e20 = d.ema20[i];
    const e89 = d.ema89[i];
    const e200 = d.ema200[i];
    const stDir = d.st.dir[i];
    const prevStDir = d.st.dir[i - 1];
    const flip = d.st.flips[i];
    if (![c, e20, e89, e200].every(isFin)) {
      return { regime: 'UNKNOWN', label: 'Chờ đủ 200 nến EMA', bias: 0 };
    }
    if (flip !== 0 || (prevStDir && stDir && prevStDir !== stDir)) {
      return {
        regime: 'REVERSAL',
        label: stDir === 1 ? 'Đảo chiều tăng' : 'Đảo chiều giảm',
        bias: stDir,
      };
    }
    const spreadPct = Math.abs(e89 - e200) / c;
    if (spreadPct < 0.0018 && Math.abs(c - e89) / c < 0.0035) {
      return { regime: 'SIDEWAYS', label: 'Đi ngang / tích lũy', bias: 0 };
    }
    if (c > e89 && e89 >= e200 && stDir === 1) {
      return { regime: 'UPTREND', label: 'Xu hướng tăng', bias: 1 };
    }
    if (c < e89 && e89 <= e200 && stDir === -1) {
      return { regime: 'DOWNTREND', label: 'Xu hướng giảm', bias: -1 };
    }
    return { regime: 'SIDEWAYS', label: 'Chưa đồng thuận rõ', bias: 0 };
  }

  function findSupportResistance(bars, lookback = 60, endIdx = null) {
    const end = endIdx == null ? bars.length : Math.min(bars.length, endIdx);
    const start = Math.max(0, end - lookback);
    if (end - start < 10) return { support: null, resistance: null };
    let support = Infinity;
    let resistance = -Infinity;
    for (let i = start; i < end; i++) {
      if (isFin(bars[i].l) && bars[i].l < support) support = bars[i].l;
      if (isFin(bars[i].h) && bars[i].h > resistance) resistance = bars[i].h;
    }
    if (!isFin(support) || !isFin(resistance) || resistance <= support) {
      return { support: null, resistance: null };
    }
    return { support, resistance };
  }

  function aggregateHigherFrame(bars, baseMs, mult = 4) {
    if (!Array.isArray(bars) || !baseMs || bars.length < mult * 20) return [];
    const hMs = baseMs * mult;
    const buckets = new Map();
    for (const b of bars) {
      const k = Math.floor(b.t / hMs) * hMs;
      let g = buckets.get(k);
      if (!g) {
        g = { t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: isFin(b.v) ? b.v : 0, n: 1 };
        buckets.set(k, g);
      } else {
        if (b.h > g.h) g.h = b.h;
        if (b.l < g.l) g.l = b.l;
        g.c = b.c;
        if (isFin(b.v)) g.v += b.v;
        g.n += 1;
      }
    }
    return [...buckets.values()].filter((g) => g.n === mult).sort((a, b) => a.t - b.t);
  }

  function evaluateHigherFrameBias(bars, baseMs, indicatorsLib) {
    const htf = aggregateHigherFrame(bars, baseMs, 4);
    if (htf.length < 30 || !indicatorsLib?.compute) {
      return { available: false, bias: 0, label: 'Chưa đủ nến khung lớn' };
    }
    const hd = indicatorsLib.compute(htf);
    const i = htf.length - 1;
    const c = htf[i].c;
    const e20 = hd.ema20[i];
    const st = hd.st.dir[i];
    if (!isFin(e20) || !st) return { available: false, bias: 0, label: 'Khung lớn đang khởi tạo' };
    const bias = c > e20 && st === 1 ? 1 : c < e20 && st === -1 ? -1 : 0;
    return {
      available: true,
      bias,
      label: bias === 1 ? 'Khung lớn tăng' : bias === -1 ? 'Khung lớn giảm' : 'Khung lớn trung tính',
      barsCount: htf.length,
    };
  }

  function computeAdaptiveStop({
    side,
    entry,
    atr,
    slPct = 0.004,
    structurePrice = null,
    minSlPct = 0.0025,
    maxSlPct = 0.025,
    atrMult = 1.6,
  }) {
    if (![1, -1].includes(side) || !isFin(entry) || entry <= 0) {
      return null;
    }
    const volDistPct = isFin(atr) && atr > 0 ? Math.min(maxSlPct, Math.max(minSlPct, (atr * atrMult) / entry)) : slPct;
    const baseDistPct = Math.min(maxSlPct, Math.max(minSlPct, Math.max(slPct * 0.85, volDistPct)));
    let rawStop = entry * (1 - side * baseDistPct);

    // Anchor to nearby structure only if it does not exceed maxSlPct loss cap.
    if (isFin(structurePrice) && structurePrice > 0) {
      const structDistPct = side * (entry - structurePrice) / entry;
      if (structDistPct >= minSlPct && structDistPct <= Math.min(maxSlPct, slPct * 1.35)) {
        const buffer = entry * 0.0005;
        const structStop = side === 1 ? structurePrice - buffer : structurePrice + buffer;
        rawStop = side === 1 ? Math.min(rawStop, structStop) : Math.max(rawStop, structStop);
      }
    }

    // Clamp strictly within hard loss bounds.
    const maxStopDist = entry * maxSlPct;
    const minStopDist = entry * minSlPct;
    const dist = Math.min(maxStopDist, Math.max(minStopDist, side * (entry - rawStop)));
    const stop = entry - side * dist;
    return {
      stop,
      stopPct: dist / entry,
      stopType: 'HARD_STOP',
      stopLabel: STOP_TYPES.HARD_STOP,
      atrUsed: isFin(atr) ? atr : null,
    };
  }

  function tightenStopOnly(side, currentStop, proposedStop) {
    if (![1, -1].includes(side) || !isFin(currentStop) || !isFin(proposedStop)) return currentStop;
    // Strict invariant: NEVER loosen stop loss!
    return side === 1 ? Math.max(currentStop, proposedStop) : Math.min(currentStop, proposedStop);
  }

  function computeBreakEvenStop(side, entry, fee = 0.0006, slipBuffer = 0.0002) {
    const roundTrip = Math.max(0, Number(fee) || 0) * 2 + Math.max(0, Number(slipBuffer) || 0);
    return entry * (1 + side * roundTrip);
  }

  function evaluateSmartEntry({
    bars,
    d,
    baseMs = 900_000,
    indicatorsLib = null,
    fibLib = null,
    fee = 0.0006,
    slip = 0.0002,
    slPct = 0.004,
    tpMult = 2.0,
    minRR = 1.4,
    lastExitBar = 0,
    cooldownBars = 1,
    index = null,
  }) {
    if (!Array.isArray(bars) || !d || bars.length < 201) {
      return {
        action: 'HOLD',
        side: 0,
        reason: 'Chưa đủ 201 nến đã đóng cho phân tích đa khung & EMA200.',
        confidence: 0,
        regime: 'UNKNOWN',
        volatility: 'UNKNOWN',
        rrNet: null,
        stopPlan: null,
      };
    }

    const i = index == null ? bars.length - 1 : Math.min(bars.length - 1, Math.max(200, index));
    const sliceBars = index == null ? bars : bars.slice(0, i + 1);
    const bar = bars[i];
    const prev = bars[i - 1];
    const c = bar.c;
    const e5 = d.ema5[i];
    const e20 = d.ema20[i];
    const e89 = d.ema89[i];
    const e200 = d.ema200[i];
    const rsi12 = d.rsi12[i];
    const mfi14 = d.mfi[i];
    const hist = d.hist[i];
    const prevHist = d.hist[i - 1];
    const vol = d.v[i];
    const vol10 = d.vol10[i];
    const stDir = d.st.dir[i];

    const atrSeries = computeATR(sliceBars, 14);
    const atr = atrSeries[i];
    const atrPct = isFin(atr) && c > 0 ? atr / c : null;
    const volatility = classifyVolatility(atrPct);
    const regimeInfo = detectRegime(bars, d, i);
    const htf = evaluateHigherFrameBias(sliceBars, baseMs, indicatorsLib);
    const sr = findSupportResistance(sliceBars, 60);

    // Anti-reentry guard after recent exit when market bar hasn't progressed enough.
    if (lastExitBar && bar.t <= lastExitBar + cooldownBars * baseMs) {
      return {
        action: 'HOLD',
        side: 0,
        reason: 'Chống tái vào lệnh liên tục: đang chờ cấu trúc nến mới sau lần thoát trước.',
        confidence: 0,
        regime: regimeInfo.regime,
        volatility,
        htfBias: htf.label,
        rrNet: null,
        stopPlan: null,
      };
    }

    if (![c, e5, e20, e89, e200, rsi12, hist].every(isFin)) {
      return {
        action: 'HOLD',
        side: 0,
        reason: 'Chỉ báo chưa hội tụ đủ giá trị hợp lệ.',
        confidence: 0,
        regime: regimeInfo.regime,
        volatility,
        htfBias: htf.label,
        rrNet: null,
        stopPlan: null,
      };
    }

    // Score LONG and SHORT independently across multiple independent confirmations.
    let longScore = 0;
    let shortScore = 0;
    const reasons = [];

    if (e5 > e20 && e20 > e89 && e89 > e200 && c > e20 && stDir === 1) {
      longScore += 3;
      reasons.push('Đồng thuận EMA + Supertrend tăng');
    } else if (e5 < e20 && e20 < e89 && e89 < e200 && c < e20 && stDir === -1) {
      shortScore += 3;
      reasons.push('Đồng thuận EMA + Supertrend giảm');
    }

    // Higher-timeframe alignment
    if (htf.available) {
      if (htf.bias === 1) longScore += 1.5;
      else if (htf.bias === -1) shortScore += 1.5;
    }

    // Momentum confirmation (MACD histogram strengthening)
    if (hist > 0 && (!isFin(prevHist) || hist >= prevHist * 0.9)) longScore += 1;
    if (hist < 0 && (!isFin(prevHist) || hist <= prevHist * 0.9)) shortScore += 1;

    // Volume & MFI confirmation
    const volOk = !isFin(vol) || !isFin(vol10) || vol10 <= 0 ? true : vol >= vol10 * 0.85;
    if (isFin(mfi14)) {
      if (mfi14 >= 45 && mfi14 <= 72) longScore += 1;
      if (mfi14 >= 28 && mfi14 <= 55) shortScore += 1;
    }
    if (volOk) {
      if (c >= prev.c) longScore += 0.5;
      else shortScore += 0.5;
    }

    // Anti-chase filter (never buy overbought spikes or sell oversold panic)
    const chaseLong = rsi12 > 70 || (isFin(atr) && atr > 0 && c - e20 > 2.2 * atr);
    const chaseShort = rsi12 < 30 || (isFin(atr) && atr > 0 && e20 - c > 2.2 * atr);

    // Fibonacci swing context (optional, never forces entry)
    let fibNote = '';
    if (fibLib?.swing) {
      const sw = fibLib.swing(sliceBars.slice(-160));
      if (sw && Array.isArray(sw.golden) && sw.golden.length === 2) {
        const [gLo, gHi] = sw.golden[0] < sw.golden[1] ? sw.golden : [sw.golden[1], sw.golden[0]];
        if (c >= gLo * 0.996 && c <= gHi * 1.004) {
          if (sw.direction === 1) longScore += 1;
          else shortScore += 1;
          fibNote = ' · gần Golden Pocket Fibonacci';
        }
      }
    }

    // Sideways chop filter: stay flat when no real edge
    if (regimeInfo.regime === 'SIDEWAYS') {
      return {
        action: 'HOLD',
        side: 0,
        reason: `Thị trường ${regimeInfo.label} — không ép mở lệnh.`,
        confidence: Math.round(Math.max(longScore, shortScore) * 10),
        regime: regimeInfo.regime,
        volatility,
        htfBias: htf.label,
        support: sr.support,
        resistance: sr.resistance,
        rrNet: null,
        stopPlan: null,
      };
    }

    let side = 0;
    if (longScore >= 5 && longScore > shortScore + 1 && !chaseLong && (!htf.available || htf.bias >= 0) && rsi12 >= 50 && rsi12 <= 68) {
      side = 1;
    } else if (shortScore >= 5 && shortScore > longScore + 1 && !chaseShort && (!htf.available || htf.bias <= 0) && rsi12 >= 32 && rsi12 <= 50) {
      side = -1;
    }

    if (side === 0) {
      const extra = chaseLong ? ' (tránh mua đuổi quá nóng)' : chaseShort ? ' (tránh bán đuổi quá sâu)' : '';
      return {
        action: 'HOLD',
        side: 0,
        reason: `Chưa đủ đồng thuận đa khung/chỉ báo${extra}${fibNote}.`,
        confidence: Math.round(Math.min(100, Math.max(longScore, shortScore) * 14)),
        regime: regimeInfo.regime,
        volatility,
        htfBias: htf.label,
        support: sr.support,
        resistance: sr.resistance,
        rrNet: null,
        stopPlan: null,
      };
    }

    const structPrice = side === 1 ? sr.support : sr.resistance;
    const stopPlan = computeAdaptiveStop({
      side,
      entry: c,
      atr,
      slPct,
      structurePrice: structPrice,
    });
    const roundTripCost = 2 * fee + 2 * slip;
    const riskNetPct = stopPlan.stopPct + roundTripCost;
    const targetPct = Math.max(slPct * tpMult, stopPlan.stopPct * tpMult);
    const rewardNetPct = targetPct - roundTripCost;
    const rrNet = riskNetPct > 0 ? rewardNetPct / riskNetPct : 0;

    if (rrNet < minRR) {
      return {
        action: 'HOLD',
        side: 0,
        reason: `Tỷ lệ Lợi nhuận/Rủi ro ròng sau phí chưa đạt (${rrNet.toFixed(2)} < ${minRR.toFixed(2)}).`,
        confidence: Math.round(Math.min(100, (side === 1 ? longScore : shortScore) * 14)),
        regime: regimeInfo.regime,
        volatility,
        htfBias: htf.label,
        support: sr.support,
        resistance: sr.resistance,
        rrNet,
        stopPlan,
      };
    }

    // Resistance/support clearance check (avoid buying right into ceiling or shorting floor)
    if (side === 1 && isFin(sr.resistance) && (sr.resistance - c) / c < stopPlan.stopPct * 0.5) {
      return {
        action: 'HOLD',
        side: 0,
        reason: 'Giá sát vùng kháng cự — tránh mua đuổi.',
        confidence: 45,
        regime: regimeInfo.regime,
        volatility,
        htfBias: htf.label,
        support: sr.support,
        resistance: sr.resistance,
        rrNet,
        stopPlan,
      };
    }
    if (side === -1 && isFin(sr.support) && (c - sr.support) / c < stopPlan.stopPct * 0.5) {
      return {
        action: 'HOLD',
        side: 0,
        reason: 'Giá sát vùng hỗ trợ — tránh bán đuổi.',
        confidence: 45,
        regime: regimeInfo.regime,
        volatility,
        htfBias: htf.label,
        support: sr.support,
        resistance: sr.resistance,
        rrNet,
        stopPlan,
      };
    }

    return {
      action: side === 1 ? 'BUY / LONG' : 'SELL / SHORT',
      side,
      reason: `${reasons.join(' · ')} · R:R sau phí ${rrNet.toFixed(2)}${fibNote}`,
      confidence: Math.round(Math.min(95, (side === 1 ? longScore : shortScore) * 14)),
      regime: regimeInfo.regime,
      volatility,
      htfBias: htf.label,
      support: sr.support,
      resistance: sr.resistance,
      atr,
      rrNet,
      targetPrice: c * (1 + side * targetPct),
      stopPlan,
    };
  }

  function evaluateSmartExit({
    pos,
    exitPrice,
    atr = null,
    trendSignal = 0,
    volatility = 'NORMAL_VOL',
    fee = 0.0006,
    slip = 0.0002,
    riskLimitHit = false,
  }) {
    if (!pos || !isFin(exitPrice) || exitPrice <= 0) {
      return { decision: 'HOLD', closeRatio: 0, stopType: pos?.stopType || 'HARD_STOP', nextStop: pos?.stop, reason: 'Thiếu dữ liệu giá.' };
    }
    const side = pos.side;
    const entry = pos.entry;
    const curStop = pos.stop;
    const curStopType = pos.stopType || 'HARD_STOP';
    const feeVal = isFin(pos.cfg?.fee) ? pos.cfg.fee : fee;
    const slPct = isFin(pos.cfg?.sl) ? pos.cfg.sl : 0.004;
    const tpBase = isFin(pos.cfg?.tp) ? pos.cfg.tp : 0.005;
    const pnlPct = side * (exitPrice / entry - 1);
    const riskDistPct = Math.max(0.002, Math.abs(entry - curStop) / entry || slPct);
    const rMultiple = pnlPct / (pos.initialRiskPct || riskDistPct);
    const beStop = computeBreakEvenStop(side, entry, feeVal, slip);

    // 1. Mandatory capital protection full close
    if (riskLimitHit) {
      return {
        decision: 'HARD STOP',
        closeRatio: 1,
        stopType: 'HARD_STOP',
        nextStop: curStop,
        reason: 'Chạm giới hạn bảo vệ vốn bắt buộc — đóng toàn bộ.',
      };
    }

    // 2. Existing stop hit — distinguish HARD STOP / BREAK-EVEN STOP / TRAILING STOP
    if (side * (exitPrice - curStop) <= 0) {
      const event = STOP_TYPES[curStopType] || 'HARD STOP';
      return {
        decision: event,
        closeRatio: 1,
        stopType: curStopType,
        nextStop: curStop,
        reason:
          curStopType === 'BREAK_EVEN'
            ? 'Đóng hòa vốn sau phí để bảo toàn vốn.'
            : curStopType === 'TRAILING'
              ? 'Chốt lời theo Trailing Stop động.'
              : 'Chạm Hard Stop bảo vệ vốn.',
      };
    }

    // 3. Partial profit-taking & progressive stop protection
    const stage = Number(pos.stage) || 0;
    const targetHit =
      (stage === 0 && pnlPct >= tpBase) ||
      (stage === 1 && pnlPct >= tpBase * 1.5) ||
      (stage === 2 && pnlPct >= tpBase * 2.0);
    if (targetHit && !pos.cfg?.manualProtection) {
      const ratio = stage === 0 ? 0.3 : stage === 1 ? 0.3 : 0.25;
      const proposedStop =
        stage === 0
          ? beStop
          : entry * (1 + side * (tpBase * (stage >= 2 ? 1.0 : 0.35)));
      const nextStop = tightenStopOnly(side, curStop, proposedStop);
      const nextStopType = stage === 0 ? 'BREAK_EVEN' : 'TRAILING';
      return {
        decision: 'TAKE PROFIT',
        closeRatio: ratio,
        nextStage: stage + 1,
        nextStop,
        stopType: nextStopType,
        reason: `Chốt lời từng phần TP${stage + 1} (${Math.round(ratio * 100)}%) & nâng stop lên ${STOP_TYPES[nextStopType]}.`,
      };
    }

    // 4. Move to Break-Even after +1.0R net gain (never loosens stop)
    let nextStop = curStop;
    let nextStopType = curStopType;
    if (rMultiple >= 1.0 && side * (beStop - curStop) > 0) {
      nextStop = tightenStopOnly(side, curStop, beStop);
      nextStopType = 'BREAK_EVEN';
    }

    // 5. Partial de-risking on trend weakening (distinguish pullback vs reversal)
    if (rMultiple >= 0.6 && trendSignal !== 0 && trendSignal !== side && stage < 2 && !pos.cfg?.manualProtection) {
      return {
        decision: 'PARTIAL CLOSE',
        closeRatio: 0.35,
        nextStop: tightenStopOnly(side, nextStop, beStop),
        stopType: side * (tightenStopOnly(side, nextStop, beStop) - entry) >= 0 ? 'BREAK_EVEN' : nextStopType,
        reason: 'Xu hướng suy yếu/đảo chiều — giảm 35% vị thế và kéo stop về hòa vốn sau phí.',
      };
    }

    // 6. Adaptive ATR trailing stop once in profit (stage >= 1 or >= 1.5R)
    if ((stage >= 1 || rMultiple >= 1.5) && isFin(atr) && atr > 0) {
      const trailMult = volatility === 'HIGH_VOL' ? 1.4 : volatility === 'LOW_VOL' ? 2.2 : 1.8;
      const best = isFin(pos.best)
        ? side === 1
          ? Math.max(pos.best, exitPrice)
          : Math.min(pos.best, exitPrice)
        : exitPrice;
      const candidate = best - side * atr * trailMult;
      const tightened = tightenStopOnly(side, nextStop, candidate);
      if (tightened !== nextStop) {
        nextStop = tightened;
        nextStopType = side * (nextStop - beStop) > 0 ? 'TRAILING' : nextStopType;
      }
    }

    return {
      decision: 'HOLD',
      closeRatio: 0,
      nextStop,
      stopType: nextStopType,
      reason:
        nextStop !== curStop
          ? `Giữ vị thế & cập nhật ${STOP_TYPES[nextStopType]}.`
          : volatility === 'HIGH_VOL'
            ? 'Giữ vị thế — biến động cao nhưng chưa phá cấu trúc dừng.'
            : 'Giữ vị thế theo xu hướng.',
    };
  }

  function evaluateHedgeOptions({
    pos,
    markPrice,
    freeCash,
    remainingRiskBudget,
    trendSignal = 0,
    volatility = 'NORMAL_VOL',
    fee = 0.0006,
    fundingRate = 0.0001,
    hedgeEnabled = ENABLE_SMART_HEDGE_DEFAULT,
  }) {
    if (!pos || !isFin(markPrice) || markPrice <= 0) {
      return { recommended: 'HOLD', hedgeEnabled: false, options: [], reason: 'Không có vị thế cần phòng hộ.' };
    }
    const notional = pos.qty * markPrice;
    const unreal = (markPrice - pos.entry) * pos.qty * pos.side;
    const adverse = unreal < 0 && trendSignal === -pos.side;
    const reduceRatio = 0.4;
    const reduceFee = notional * reduceRatio * fee;
    const hedgeNotional = notional * 0.5;
    const hedgeMargin = hedgeNotional / Math.max(1, pos.cfg?.lev || 1);
    const hedgeRoundTripCost = hedgeNotional * (fee * 2 + Math.abs(fundingRate));

    const options = [
      {
        action: 'HOLD',
        label: 'Giữ vị thế',
        estCost: 0,
        estRiskUsdt: Math.max(0, pos.side * (pos.entry - pos.stop) * pos.qty + notional * fee),
        note: adverse ? 'Đang ngược xu hướng ngắn hạn; theo dõi sát Hard Stop.' : 'Cấu trúc vẫn ổn định.',
      },
      {
        action: 'PARTIAL CLOSE',
        label: 'Giảm 40% vị thế',
        estCost: reduceFee,
        estRiskUsdt: Math.max(0, pos.side * (pos.entry - pos.stop) * pos.qty * (1 - reduceRatio) + notional * (1 - reduceRatio) * fee),
        note: 'Giảm phơi nhiễm ngay, không tốn thêm ký quỹ.',
      },
      {
        action: 'HEDGE',
        label: 'Phòng hộ 50% ngược chiều',
        estCost: hedgeRoundTripCost,
        estMarginRequired: hedgeMargin,
        estRiskUsdt: Math.max(0, Math.abs(unreal) * 0.5 + hedgeRoundTripCost),
        note: hedgeEnabled
          ? 'Chỉ hợp lệ khi đủ ký quỹ & không vượt ngân sách rủi ro.'
          : 'Mặc định OFF — chỉ nghiên cứu cho đến khi hoàn tất backtest/paper trading.',
      },
    ];

    let recommended = 'HOLD';
    let reason = 'Giữ vị thế theo Hard Stop hiện hữu.';
    if (adverse && volatility === 'HIGH_VOL') {
      if (hedgeEnabled && freeCash >= hedgeMargin + hedgeRoundTripCost && remainingRiskBudget > hedgeRoundTripCost * 2) {
        recommended = 'HEDGE';
        reason = 'Biến động cao ngược chiều — có thể phòng hộ 50% trong hạn mức rủi ro.';
      } else {
        recommended = 'PARTIAL CLOSE';
        reason = 'Biến động cao ngược chiều — ưu tiên giảm vị thế thay vì tăng đòn bẩy.';
      }
    }

    return {
      recommended,
      hedgeEnabled: !!hedgeEnabled,
      shouldUnhedge: !!pos.isHedge && trendSignal === pos.side,
      options,
      reason,
    };
  }

  function evaluateCapitalGuard({ base, cash, dailyPnl = 0, dailyLossLimitPct = 3, peakEquity = base, maxDrawdownPct = 8, streak = 0, maxStreak = 2, totalNotional = 0, maxNotionalMult = 6 }) {
    const equity = Number(cash) || 0;
    const drawdownPct = peakEquity > 0 ? Math.max(0, ((peakEquity - equity) / peakEquity) * 100) : 0;
    const dailyLossPct = base > 0 ? Math.max(0, (-dailyPnl / base) * 100) : 0;
    const notionalMult = equity > 0 ? totalNotional / equity : 0;
    const reasons = [];
    let blocked = false;
    let riskLevel = 'LOW';

    if (streak >= maxStreak) {
      blocked = true;
      riskLevel = 'HIGH';
      reasons.push(`Chuỗi thua ${streak}/${maxStreak} — khóa mở mới.`);
    } else if (streak === maxStreak - 1) {
      riskLevel = 'MEDIUM';
      reasons.push(`Cảnh báo: ${streak}/${maxStreak} lệnh thua liên tiếp.`);
    }

    if (dailyLossPct >= dailyLossLimitPct) {
      blocked = true;
      riskLevel = 'HIGH';
      reasons.push(`Chạm hạn mức lỗ ngày (${dailyLossPct.toFixed(2)}% ≥ ${dailyLossLimitPct}%).`);
    }
    if (drawdownPct >= maxDrawdownPct) {
      blocked = true;
      riskLevel = 'HIGH';
      reasons.push(`Drawdown vượt ngưỡng (${drawdownPct.toFixed(2)}% ≥ ${maxDrawdownPct}%).`);
    }
    if (notionalMult > maxNotionalMult) {
      riskLevel = riskLevel === 'HIGH' ? 'HIGH' : 'MEDIUM';
      reasons.push(`Tổng đòn bẩy phơi nhiễm cao (${notionalMult.toFixed(1)}× vốn).`);
    }

    return {
      blocked,
      riskLevel,
      drawdownPct,
      dailyLossPct,
      notionalMult,
      reason: reasons.join(' · ') || 'Bảo vệ vốn trong vùng an toàn.',
    };
  }

  function evaluatePositionGuardian({
    pos,
    exitPrice,
    bars = [],
    d = null,
    baseMs = 900_000,
    mode = 'advisory',
    freeCash = 0,
    remainingRiskBudget = 0,
    fundingRate = 0.0001,
    hedgeEnabled = ENABLE_SMART_HEDGE_DEFAULT,
    riskLimitHit = false,
  }) {
    const safeMode = GUARDIAN_MODES.includes(mode) ? mode : 'advisory';
    if (!pos) {
      return { mode: safeMode, decision: 'HOLD', riskLevel: 'LOW', reason: 'Chưa có vị thế đang mở.', hedge: null };
    }
    const atrSeries = bars.length >= 14 ? computeATR(bars, 14) : [];
    const atr = atrSeries.length ? atrSeries[atrSeries.length - 1] : null;
    const volatility = classifyVolatility(isFin(atr) && exitPrice > 0 ? atr / exitPrice : null);
    const trendSignal = d?.st?.dir?.length ? d.st.dir[d.st.dir.length - 1] : 0;
    const exitEval = evaluateSmartExit({
      pos,
      exitPrice,
      atr,
      trendSignal,
      volatility,
      fee: pos.cfg?.fee ?? 0.0006,
      riskLimitHit,
    });
    const hedgeEval = evaluateHedgeOptions({
      pos,
      markPrice: exitPrice,
      freeCash,
      remainingRiskBudget,
      trendSignal,
      volatility,
      fee: pos.cfg?.fee ?? 0.0006,
      fundingRate,
      hedgeEnabled,
    });
    const riskLevel =
      exitEval.decision === 'HARD STOP' || riskLimitHit
        ? 'HIGH'
        : volatility === 'HIGH_VOL' || exitEval.decision === 'PARTIAL CLOSE'
          ? 'MEDIUM'
          : 'LOW';

    return {
      mode: safeMode,
      decision: exitEval.decision,
      closeRatio: exitEval.closeRatio,
      nextStage: exitEval.nextStage,
      nextStop: exitEval.nextStop,
      stopType: exitEval.stopType,
      stopLabel: STOP_TYPES[exitEval.stopType] || STOP_TYPES.HARD_STOP,
      volatility,
      riskLevel,
      reason: exitEval.reason,
      autoApply: safeMode === 'auto',
      hedge: hedgeEval,
    };
  }

  root.NexoAdaptiveRisk = {
    ENABLE_SMART_HEDGE_DEFAULT,
    STOP_TYPES,
    GUARDIAN_MODES,
    JOURNAL_EVENTS,
    computeATR,
    classifyVolatility,
    detectRegime,
    findSupportResistance,
    aggregateHigherFrame,
    evaluateHigherFrameBias,
    computeAdaptiveStop,
    tightenStopOnly,
    computeBreakEvenStop,
    evaluateSmartEntry,
    evaluateSmartExit,
    evaluateHedgeOptions,
    evaluateCapitalGuard,
    evaluatePositionGuardian,
  };
})(typeof window === 'undefined' ? globalThis : window);
