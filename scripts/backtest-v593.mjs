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
  for (const file of ['indicators.js', 'fibonacci.js', 'protection.js', 'adaptive-risk.js']) {
    const code = fs.readFileSync(path.join(publicDir, file), 'utf-8');
    vm.runInContext(code, ctx, { filename: file });
  }
  return {
    ind: ctx.NexoIndicators,
    fib: ctx.NexoFibonacci,
    prot: ctx.NexoProtection,
    adapt: ctx.NexoAdaptiveRisk,
  };
}

async function fetchBitgetClosedCandles(symbol = 'ZECUSDT', granularity = '15m', pages = 6) {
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
    if (!res.ok) throw new Error(`Bitget HTTP ${res.status}`);
    const json = await res.json();
    if (json.code !== '00000' || !Array.isArray(json.data) || !json.data.length) break;

    const batch = json.data
      .map((x) => ({ t: Number(x[0]), o: Number(x[1]), h: Number(x[2]), l: Number(x[3]), c: Number(x[4]), v: Number(x[5]) }))
      .filter((b) => Number.isFinite(b.t) && b.l > 0 && b.t + stepMs <= now);
    if (!batch.length) break;
    for (const b of batch) merged.set(b.t, b);
    const oldest = Math.min(...batch.map((b) => b.t));
    if (oldest >= endTime) break;
    endTime = oldest - 1;
  }

  return [...merged.values()].sort((a, b) => a.t - b.t);
}

// Conservative replay: strictly closed bars, next-candle open entry, stop-first ambiguity, fees + slippage + funding.
function runReplay(bars, libs, mode = 'v592', opts = {}) {
  const base = opts.base ?? 100;
  const margin = opts.margin ?? 10;
  const lev = opts.lev ?? 5;
  const feeRate = opts.fee ?? 0.0006;
  const slip = opts.slip ?? 0.0002;
  const fundingPer8h = opts.funding ?? 0.0001;
  const slPct = opts.sl ?? 0.004;
  const tpPct = opts.tp ?? 0.006;
  const stepMs = opts.stepMs ?? 900_000;

  const d = libs.ind.compute(bars);
  const atrSeries = libs.adapt.computeATR(bars, 14);

  let cash = base;
  let peak = base;
  let maxDd = 0;
  let totalFees = 0;
  let totalFunding = 0;
  let stopLosses = 0;
  let trades = [];
  let pos = null;
  let lastExitBar = 0;

  const closePart = (priceRaw, qty, reason, ts, isStop = false) => {
    const fill = pos.side === 1 ? priceRaw * (1 - slip) : priceRaw * (1 + slip);
    const fee = fill * qty * feeRate;
    const pnl = (fill - pos.entry) * qty * pos.side - fee;
    cash += pnl;
    totalFees += fee;
    pos.real += pnl;
    pos.qty -= qty;
    if (pos.qty <= 1e-9) {
      trades.push({ net: pos.real, reason, ts });
      if (isStop && pos.real < 0) stopLosses++;
      pos = null;
      lastExitBar = ts;
    }
    if (cash > peak) peak = cash;
    const dd = peak > 0 ? ((peak - cash) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  };

  for (let i = 201; i < bars.length - 1; i++) {
    const b = bars[i];
    const next = bars[i + 1]; // Next-candle open entry (no look-ahead!)

    if (pos) {
      // Apply approximate 8h funding when crossing an 8h UTC boundary
      if (Math.floor(b.t / 28_800_000) > Math.floor((b.t - stepMs) / 28_800_000)) {
        const fCost = pos.qty * b.o * fundingPer8h;
        cash -= fCost;
        pos.real -= fCost;
        totalFunding += fCost;
      }

      // Stop-first conservative check inside bar
      const hitStop = pos.side === 1 ? b.l <= pos.stop : b.h >= pos.stop;
      if (hitStop) {
        closePart(pos.stop, pos.qty, pos.stopType || 'HARD STOP', b.t, pos.stopType === 'HARD_STOP');
        continue;
      }

      if (mode === 'v592') {
        const tp1 = pos.entry * (1 + pos.side * tpPct);
        const hitTp = pos.side === 1 ? b.h >= tp1 : b.l <= tp1;
        if (hitTp) {
          closePart(tp1, pos.qty, 'TAKE PROFIT', b.t, false);
        }
      } else {
        const ev = libs.adapt.evaluateSmartExit({
          pos,
          exitPrice: b.c,
          atr: atrSeries[i],
          trendSignal: d.st.dir[i],
          volatility: libs.adapt.classifyVolatility(atrSeries[i] ? atrSeries[i] / b.c : null),
          fee: feeRate,
          slip,
        });
        if (ev.nextStop != null) {
          pos.stop = libs.adapt.tightenStopOnly(pos.side, pos.stop, ev.nextStop);
          pos.stopType = ev.stopType;
        }
        if (ev.closeRatio >= 0.999) {
          closePart(b.c, pos.qty, ev.decision, b.t, ev.decision === 'HARD STOP');
        } else if (ev.closeRatio > 0) {
          pos.stage = ev.nextStage ?? pos.stage + 1;
          closePart(b.c, pos.qty * ev.closeRatio, ev.decision, b.t, false);
        }
      }
      continue;
    }

    // Signal strictly uses bars[0..i] closed candles
    let side = 0;
    let initStop = null;
    if (mode === 'v592') {
      const s = libs.prot.signal(bars.slice(0, i + 1), {
        ema5: d.ema5.slice(0, i + 1),
        ema20: d.ema20.slice(0, i + 1),
        ema89: d.ema89.slice(0, i + 1),
        ema200: d.ema200.slice(0, i + 1),
        rsi12: d.rsi12.slice(0, i + 1),
        hist: d.hist.slice(0, i + 1),
        st: { dir: d.st.dir.slice(0, i + 1) },
      });
      side = s.side;
      if (side) initStop = next.o * (1 - side * slPct);
    } else {
      const s = libs.adapt.evaluateSmartEntry({
        bars,
        d,
        index: i,
        baseMs: stepMs,
        indicatorsLib: libs.ind,
        fibLib: libs.fib,
        fee: feeRate,
        slip,
        slPct,
        tpMult: 2.0,
        minRR: 1.4,
        lastExitBar,
        cooldownBars: 1,
      });
      side = s.side;
      if (side && s.stopPlan) {
        initStop = next.o * (1 - side * s.stopPlan.stopPct);
      }
    }

    if (side !== 0 && initStop) {
      const entry = side === 1 ? next.o * (1 + slip) : next.o * (1 - slip);
      const notional = Math.min(margin, Math.max(0, cash * 0.5)) * lev;
      if (notional < lev) continue;
      const qty = notional / entry;
      const fee = notional * feeRate;
      cash -= fee;
      totalFees += fee;
      pos = {
        side,
        entry,
        qty,
        total: qty,
        stage: 0,
        best: entry,
        stop: initStop,
        stopType: 'HARD_STOP',
        initialRiskPct: Math.abs(entry - initStop) / entry,
        real: -fee,
        cfg: { fee: feeRate, sl: slPct, tp: tpPct, lev },
      };
    }
  }

  const wins = trades.filter((t) => t.net > 0);
  const losses = trades.filter((t) => t.net < 0);
  const grossWin = wins.reduce((s, t) => s + t.net, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.net, 0));
  return {
    mode,
    trades: trades.length,
    winRate: trades.length ? (wins.length / trades.length) * 100 : null,
    netPnl: cash - base,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    maxDrawdownPct: maxDd,
    totalFees,
    totalFunding,
    stopLosses,
    openAtEnd: !!pos,
  };
}

async function main() {
  const libs = loadLibs();
  let bars;
  try {
    bars = await fetchBitgetClosedCandles('ZECUSDT', '15m', 6);
  } catch (err) {
    console.log(JSON.stringify({ ok: false, reason: `Không truy cập được Bitget public API: ${err.message}` }, null, 2));
    return;
  }

  if (bars.length < 250) {
    console.log(JSON.stringify({ ok: false, reason: `Không đủ dữ liệu nến (${bars.length})` }, null, 2));
    return;
  }

  const fromIso = new Date(bars[0].t).toISOString();
  const toIso = new Date(bars.at(-1).t).toISOString();
  const r592 = runReplay(bars, libs, 'v592');
  const r593 = runReplay(bars, libs, 'v593');

  console.log(JSON.stringify({
    ok: true,
    symbol: 'ZECUSDT',
    frame: '15m',
    bars: bars.length,
    range: { from: fromIso, to: toIso },
    privateTradesNote: 'Không có nhật ký Neon riêng cho ZECUSDT LONG #10, #11, #12 ngày 31/12/2026 trong container; không giả lập giao dịch riêng tư.',
    v592: r592,
    v593: r593,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
