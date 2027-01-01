import { LIVE_TRADING_ENABLED, PAPER_ONLY, computeBotExecutionHealth } from './constants.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function buildDailyReport(state, bot = null, now = Date.now()) {
  const safeState = state && typeof state === 'object' ? state : {};
  const logs = Array.isArray(safeState.logs) ? safeState.logs : [];
  const since = now - DAY_MS;

  const recentLogs = logs.filter((x) => x && Number.isFinite(Number(x.ts)) && Number(x.ts) >= since);
  const tradeEvents = recentLogs.filter((x) => {
    const ev = String(x.event || '').toUpperCase();
    return ev.includes('CLOSE') || ev.includes('TP') || ev.includes('SL') || ev.includes('STOP') || ev.includes('BUY') || ev.includes('SELL');
  });

  let netPnl = 0;
  let totalFees = 0;
  let wins = 0;
  let losses = 0;
  let peak = 0;
  let running = 0;
  let maxDrawdown = 0;

  const chron = [...recentLogs].sort((a, b) => Number(a.ts) - Number(b.ts));
  for (const x of chron) {
    const pl = Number(x.pl || 0);
    const fee = Number(x.fee || 0);
    if (Number.isFinite(pl)) {
      netPnl += pl;
      running += pl;
      if (running > peak) peak = running;
      const dd = peak - running;
      if (dd > maxDrawdown) maxDrawdown = dd;
      const ev = String(x.event || '').toUpperCase();
      if (ev.includes('CLOSE') || ev.includes('TP') || ev.includes('STOP')) {
        if (pl > 0) wins += 1;
        else if (pl < 0) losses += 1;
      }
    }
    if (Number.isFinite(fee)) totalFees += fee;
  }

  const openPositions = Object.entries(safeState.positions || {})
    .filter(([, p]) => Boolean(p))
    .map(([source, p]) => ({
      source,
      side: p.side === 1 ? 'LONG' : 'SHORT',
      entry: Number(p.entry || 0),
      qty: Number(p.qty || 0),
      stop: Number(p.stop || 0),
      margin: Number(p.margin || 0),
    }));

  const closedTrades = wins + losses;
  const health = bot ? computeBotExecutionHealth(bot, now) : null;

  return {
    ok: true,
    generatedAt: now,
    periodStart: since,
    periodLabel: '24h',
    paperOnly: PAPER_ONLY,
    liveTradingEnabled: LIVE_TRADING_ENABLED,
    symbol: safeState.pair || 'ZECUSDT',
    equity: Number(safeState.cash ?? 100),
    baseCapital: Number(safeState.base ?? 100),
    netPnl24h: Number(netPnl.toFixed(4)),
    totalFees24h: Number(totalFees.toFixed(4)),
    maxDrawdown24h: Number(maxDrawdown.toFixed(4)),
    events24h: tradeEvents.length,
    closedTrades24h: closedTrades,
    wins24h: wins,
    losses24h: losses,
    winRate24h: closedTrades > 0 ? Number(((wins / closedTrades) * 100).toFixed(1)) : 0,
    openPositions,
    botState: health ? health.effectiveState : (bot?.state || 'UNKNOWN'),
    botHealthy: health ? health.isHealthy : false,
    signalReason: safeState.botMeta?.signalReason || null,
  };
}
