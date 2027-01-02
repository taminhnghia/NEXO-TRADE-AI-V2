
// Legacy positions without an execution tag were created in the local Paper ledger.
// Only an explicit exchange-mode tag may authorize an exchange-side close.
export function positionExecutionMode(position) {
  return position?.execution?.mode === 'bitget-demo' ? 'bitget-demo' : 'paper';
}
export function pendingExecutionMode(order) {
  return order?.executionMode === 'bitget-demo' || order?.exchangeOrderId ? 'bitget-demo' : 'paper';
}
export function hasForeignExecutionExposure(state, mode) {
  return Object.values(state?.positions || {}).some(p => p && positionExecutionMode(p) !== mode)
    || (Array.isArray(state?.pendingCloseOrders) ? state.pendingCloseOrders : []).some(o => o && pendingExecutionMode(o) !== mode);
}
export function hasDemoExposure(state) {
  return Object.values(state?.positions || {}).some(p => p && positionExecutionMode(p) === 'bitget-demo')
    || (Array.isArray(state?.pendingCloseOrders) ? state.pendingCloseOrders : []).some(o => o && pendingExecutionMode(o) === 'bitget-demo');
}

export const APP_VERSION = '10.0.0';
export const BASELINE_VERSION = '5.8.4';

// Hard safety invariants — live exchange execution is permanently OFF in V10.0.0.
export const PAPER_ONLY = true;
export const LIVE_TRADING_ENABLED = false;
export const EXECUTION_MODES = ['paper', 'bitget-demo', 'live'];
export const DEFAULT_EXECUTION_MODE = 'paper';

export const DEFAULT_OWNER_ID = 'primary-owner';
export const BOT_LOCK_ID = 'nexo-primary-bot';

// Strict 48-hour re-authentication window (never extended by heartbeat/refresh).
export const AUTH_MAX_AGE_MS = 48 * 60 * 60 * 1000;

// ONE BOT - ONE SESSION lease & distributed server execution lock timing.
export const BOT_LEASE_TTL_MS = 60 * 1000;
export const BOT_EXEC_LEASE_TTL_MS = 25 * 1000;
export const BOT_TICK_INTERVAL_MS = 15 * 1000;
export const BOT_TICK_STALE_MS_IN_PROCESS = 60 * 1000;
export const BOT_TICK_STALE_MS_CRON = 5 * 60 * 1000;
export const QUOTE_FRESH_MS = 20 * 1000;

export const ALLOWED_SYMBOLS = ['ZECUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT'];
export const ALLOWED_FRAMES = ['1m', '5m', '15m', '1H'];
export const FRAME_MS = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1H': 3_600_000,
};

export const SESSION_COOKIE_NAME = 'nexo_session';
export const CSRF_HEADER_NAME = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'NEXOTradeAI';
export const LEGACY_STORAGE_KEY = 'nexo-futures-v4';

export function defaultStrategy() {
  return {
    pair: 'ZECUSDT',
    frame: '15m',
    marginMode: 'isolated',
    margin: 10,
    lev: 5,
    fee: 0.0006,
    tp: 0.005,
    sl: 0.004,
    risk: 2,
    target: 5,
    early: 12,
    peak: 15,
    recover: 5,
    maxHold: 0,
  };
}

export function defaultWorkspaceState(now = Date.now()) {
  return {
    schemaVersion: '10.0.0',
    base: 100,
    cash: 100,
    closed: 0,
    wins: 0,
    locked: false,
    targetHit: false,
    cycle: 0,
    session: now,
    pair: 'ZECUSDT',
    frame: '15m',
    marginMode: 'isolated',
    positions: { Bot: null, 'Thủ công': null },
    pendingCloseOrders: [],
    processedCloseIds: [],
    logs: [],
    strategy: defaultStrategy(),
    botMeta: {
      coolUntil: 0,
      lastBar: 0,
      lastSignal: 0,
      pending: 0,
      signalSide: 0,
      signalReason: 'Chờ dữ liệu thị trường công khai',
      lastPrice: null,
      lastQuoteAt: null,
    },
    updatedAt: now,
  };
}

export function defaultBotLock(now = Date.now(), runtimeMode = 'SERVER_IN_PROCESS') {
  return {
    lockId: BOT_LOCK_ID,
    ownerId: DEFAULT_OWNER_ID,
    state: 'STOPPED',
    ownerSessionId: null,
    ownerDevice: null,
    leaseUntil: null,
    // Separated heartbeats: browser presence vs actual server tick execution.
    lastHeartbeatAt: null,
    lastClientHeartbeatAt: null,
    lastServerHeartbeatAt: null,
    // Distributed execution lock & fencing token for stale-tick rejection.
    execId: null,
    execLeaseUntil: null,
    fencingToken: 0,
    processedExecIds: [],
    startedAt: null,
    pausedAt: null,
    stoppedAt: now,
    lastActionId: null,
    lastTickAt: null,
    tickCount: 0,
    lastError: null,
    runtimeMode,
    revision: 1,
    updatedAt: now,
  };
}

export function getTickStaleThresholdMs(runtimeMode = 'SERVER_IN_PROCESS') {
  const fromEnv = Number(process.env.BOT_TICK_STALE_MS);
  if (Number.isFinite(fromEnv) && fromEnv >= 15_000 && fromEnv <= 24 * 60 * 60 * 1000) {
    return fromEnv;
  }
  return runtimeMode === 'VERCEL_CRON_COMPAT' ? BOT_TICK_STALE_MS_CRON : BOT_TICK_STALE_MS_IN_PROCESS;
}

export function computeBotExecutionHealth(bot, now = Date.now()) {
  if (!bot) {
    return {
      effectiveState: 'DISCONNECTED',
      isHealthy: false,
      tickOverdue: true,
      lastServerTickAt: null,
      tickAgeMs: null,
      staleThresholdMs: BOT_TICK_STALE_MS_IN_PROCESS,
      reason: 'Không đọc được trạng thái BOT từ server.',
    };
  }
  const staleThresholdMs = getTickStaleThresholdMs(bot.runtimeMode);
  const lastServerTickAt = bot.lastServerHeartbeatAt ?? bot.lastTickAt ?? null;
  const tickAgeMs = lastServerTickAt ? Math.max(0, now - Number(lastServerTickAt)) : null;

  if (bot.state !== 'RUNNING') {
    return {
      effectiveState: bot.state,
      isHealthy: bot.state !== 'STALE',
      tickOverdue: false,
      lastServerTickAt,
      tickAgeMs,
      staleThresholdMs,
      reason: bot.state === 'STALE' ? (bot.lastError || 'Phiên BOT bị gián đoạn.') : null,
    };
  }

  // Never report RUNNING as healthy if server tick has never run (beyond grace) or is overdue.
  const startRef = bot.startedAt ?? bot.updatedAt ?? now;
  const graceExpired = now - startRef > staleThresholdMs;
  const tickOverdue = lastServerTickAt ? tickAgeMs > staleThresholdMs : graceExpired;

  if (tickOverdue) {
    return {
      effectiveState: 'STALE',
      isHealthy: false,
      tickOverdue: true,
      lastServerTickAt,
      tickAgeMs,
      staleThresholdMs,
      reason: lastServerTickAt
        ? `Nhịp server quá hạn (${Math.round(tickAgeMs / 1000)}s > ${Math.round(staleThresholdMs / 1000)}s).`
        : 'BOT chưa ghi nhận nhịp thực thi server.',
    };
  }

  return {
    effectiveState: 'RUNNING',
    isHealthy: true,
    tickOverdue: false,
    lastServerTickAt,
    tickAgeMs,
    staleThresholdMs,
    reason: null,
  };
}

export function diagnoseCapitalProtectionLock(workspaceState, bot, now = Date.now()) {
  const s = workspaceState && typeof workspaceState === 'object' ? workspaceState : {};
  const locked = Boolean(s.locked);
  const base = Number(s.base ?? 100);
  const cloudBalance = Number(s.cash ?? base);
  const riskPct = Number(s.strategy?.risk ?? 2);
  const lossLimitUsdt = Number(((base * riskPct) / 100).toFixed(4));
  const session = s.session;
  const logs = Array.isArray(s.logs) ? s.logs : [];
  const botLogs = logs.filter((l) => l && l.source === 'Bot' && (session == null || l.session === session));

  let botNetPnl = 0;
  const cyclePnl = new Map();
  let lastTriggerLog = null;
  for (const l of botLogs) {
    const pl = Number(l.pl || 0);
    if (Number.isFinite(pl)) {
      botNetPnl += pl;
      const cid = Number(l.cycle || 0);
      cyclePnl.set(cid, (cyclePnl.get(cid) || 0) + pl);
    }
    if (!lastTriggerLog && /Hạn mức lỗ|Bảo vệ vốn|thua liên tiếp/i.test(String(l.event || ''))) {
      lastTriggerLog = l;
    }
  }
  botNetPnl = Number(botNetPnl.toFixed(6));

  // Compute current consecutive losing BOT cycles (excluding open cycle).
  const openBotCycle = s.positions?.Bot ? Number(s.positions.Bot.id || 0) : null;
  const closedCycles = [...cyclePnl.entries()]
    .filter(([cid]) => cid > 0 && cid !== openBotCycle)
    .sort((a, b) => b[0] - a[0]);
  let lossStreak = 0;
  for (const [, pnl] of closedCycles) {
    if (pnl < 0) lossStreak += 1;
    else break;
  }

  const lossLimitBreached = base + botNetPnl <= base * (1 - riskPct / 100) + 1e-8;
  const streakBreached = lossStreak >= 2;
  const lastBotError = String(bot?.lastError || '');

  let triggerCode = 'UNLOCKED';
  let triggeredAt = null;
  let messageVi = 'Không có khóa bảo vệ vốn đang kích hoạt.';
  let messageEn = 'No capital protection lock is active.';

  if (locked) {
    if (lossLimitBreached || /Hạn mức lỗ/i.test(String(lastTriggerLog?.event || '')) || /giới hạn bảo vệ vốn/i.test(lastBotError)) {
      triggerCode = 'SESSION_LOSS_LIMIT';
      triggeredAt = lastTriggerLog?.ts ?? bot?.pausedAt ?? bot?.updatedAt ?? null;
      messageVi = `Khóa bảo vệ vốn kích hoạt: Lỗ phiên BOT (${botNetPnl.toFixed(2)} USDT) chạm hạn mức rủi ro -${riskPct}% (-${lossLimitUsdt.toFixed(2)} USDT trên vốn ${base.toFixed(2)} USDT).`;
      messageEn = `Capital protection lock active: BOT session loss (${botNetPnl.toFixed(2)} USDT) breached the -${riskPct}% risk limit (-${lossLimitUsdt.toFixed(2)} USDT on ${base.toFixed(2)} USDT base).`;
    } else if (streakBreached || /thua liên tiếp/i.test(lastBotError)) {
      triggerCode = 'CONSECUTIVE_LOSS_STREAK';
      triggeredAt = lastTriggerLog?.ts ?? bot?.pausedAt ?? bot?.updatedAt ?? null;
      messageVi = `Khóa bảo vệ vốn kích hoạt: ${lossStreak} chu kỳ BOT thua liên tiếp (ngưỡng tối đa 2).`;
      messageEn = `Capital protection lock active: ${lossStreak} consecutive losing BOT cycles (max threshold: 2).`;
    } else {
      triggerCode = 'MANUAL_OR_UNKNOWN_LOCK';
      triggeredAt = lastTriggerLog?.ts ?? bot?.pausedAt ?? bot?.updatedAt ?? null;
      messageVi = 'Khóa bảo vệ vốn đang bật từ trạng thái đã lưu trên Neon. Hệ thống không tự mở khóa.';
      messageEn = 'Capital protection lock is active from saved Neon state. System will not auto-unlock.';
    }
  }

  const recoveryConditions = locked
    ? [
        {
          code: 'REVIEW_LOSS_LOG',
          met: false,
          messageVi: 'Kiểm tra nhật ký giao dịch và xác nhận nguyên nhân gây chạm khóa rủi ro.',
          messageEn: 'Review transaction history and confirm the root cause of the risk trigger.',
        },
        {
          code: 'VERIFY_NO_UNKNOWN_ORDERS',
          met: true,
          messageVi: 'Đảm bảo không còn lệnh UNKNOWN hoặc vị thế lệch khi đối soát.',
          messageEn: 'Confirm zero UNKNOWN orders or unresolved reconciliation mismatches.',
        },
        {
          code: 'CHECK_AUTH_48H',
          met: true,
          messageVi: 'Xác thực lại trong vòng 48 giờ trước khi chủ động mở lại BOT.',
          messageEn: 'Ensure verified login is within the 48-hour window before manually resuming BOT.',
        },
        {
          code: 'MANUAL_OPERATOR_APPROVAL',
          met: false,
          messageVi: 'Mở khóa rủi ro & khởi động lại BOT chỉ được phép thực hiện thủ công (không tự mở).',
          messageEn: 'Unlocking risk protection and restarting BOT requires explicit manual approval.',
        },
      ]
    : [];

  return {
    locked,
    triggerCode,
    triggeredAt,
    autoCleared: false,
    autoRestart: false,
    metrics: {
      base: Number(base.toFixed(2)),
      cloudBalance: Number(cloudBalance.toFixed(2)),
      botNetPnl: Number(botNetPnl.toFixed(2)),
      riskPct,
      lossLimitUsdt,
      lossStreak,
      openBotPosition: Boolean(s.positions?.Bot),
      openManualPosition: Boolean(s.positions?.['Thủ công']),
      targetHit: Boolean(s.targetHit),
    },
    lastBotError: bot?.lastError || null,
    recoveryConditions,
    messageVi,
    messageEn,
    checkedAt: now,
  };
}

export function isValidClosedBars(bars, ms, now = Date.now(), minBars = 80) {
  if (!Array.isArray(bars) || bars.length < minBars) return false;
  for (let i = 0; i < bars.length; i++) {
    const x = bars[i];
    if (!x || ![x.t, x.o, x.h, x.l, x.c].every(Number.isFinite)) return false;
    if (x.l <= 0 || x.h < Math.max(x.o, x.c) || x.l > Math.min(x.o, x.c)) return false;
    if (x.t + ms > now) return false; // Must be strictly closed candle.
    if (i > 0 && x.t - bars[i - 1].t !== ms) return false; // Contiguous spacing.
  }
  const latest = bars.at(-1);
  return now - latest.t <= 2 * ms + 15_000;
}

export function isValidFreshQuote(quote, expectedSymbol, now = Date.now()) {
  if (!quote || typeof quote !== 'object') return false;
  if (expectedSymbol && quote.symbol !== expectedSymbol) return false;
  const { p, b, a, mark, ts } = quote;
  if (![p, b, a, mark, ts].every(Number.isFinite)) return false;
  if (p <= 0 || b <= 0 || a <= 0 || mark <= 0 || a < b) return false;
  if (Math.abs(now - ts) > QUOTE_FRESH_MS) return false;
  return true;
}

export function logEventKey(x) {
  if (!x || typeof x !== 'object') return '';
  return [
    x.ts ?? '',
    x.session ?? '',
    x.cycle ?? '',
    x.source ?? '',
    x.symbol ?? '',
    x.event ?? '',
    x.side ?? '',
    Number.isFinite(Number(x.price)) ? Number(x.price).toFixed(6) : '',
    Number.isFinite(Number(x.qty)) ? Number(x.qty).toFixed(8) : '',
  ].join('|');
}

export function sanitizeWorkspaceState(input, fallback = defaultWorkspaceState()) {
  const src = input && typeof input === 'object' ? input : {};
  const base = Number.isFinite(Number(src.base)) && Number(src.base) >= 10 && Number(src.base) <= 1_000_000
    ? Number(src.base)
    : fallback.base;
  const cash = Number.isFinite(Number(src.cash)) && Number(src.cash) >= -1_000_000 && Number(src.cash) <= 10_000_000
    ? Number(src.cash)
    : fallback.cash;
  const pair = ALLOWED_SYMBOLS.includes(src.pair) ? src.pair : fallback.pair;
  const frame = ALLOWED_FRAMES.includes(src.frame) ? src.frame : fallback.frame;
  const marginMode = src.marginMode === 'cross' ? 'cross' : 'isolated';

  const cleanPos = (p) => {
    if (!p || typeof p !== 'object') return null;
    if (!['Bot', 'Thủ công', 'Hedge'].includes(p.source)) return null;
    if (![1, -1].includes(p.side)) return null;
    const qty = Number(p.qty);
    const entry = Number(p.entry);
    const margin = Number(p.margin);
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(entry) || entry <= 0 || !Number.isFinite(margin) || margin <= 0) {
      return null;
    }
    const cfg = p.cfg && typeof p.cfg === 'object' ? p.cfg : defaultStrategy();
    const stopType = ['HARD_STOP', 'BREAK_EVEN', 'TRAILING'].includes(p.stopType) ? p.stopType : 'HARD_STOP';
    return {
      id: Number.isFinite(Number(p.id)) ? Number(p.id) : 1,
      source: p.source,
      opened: Number.isFinite(Number(p.opened)) ? Number(p.opened) : Date.now(),
      side: p.side,
      entry,
      anchor: Number.isFinite(Number(p.anchor)) ? Number(p.anchor) : entry,
      qty,
      total: Number.isFinite(Number(p.total)) && Number(p.total) > 0 ? Number(p.total) : qty,
      margin,
      adds: Number.isFinite(Number(p.adds)) ? Number(p.adds) : 1,
      stage: Number.isFinite(Number(p.stage)) ? Number(p.stage) : 0,
      real: Number.isFinite(Number(p.real)) ? Number(p.real) : 0,
      best: Number.isFinite(Number(p.best)) ? Number(p.best) : entry,
      stop: Number.isFinite(Number(p.stop)) ? Number(p.stop) : entry,
      stopType,
      ...(Number.isFinite(Number(p.initialRiskPct)) && Number(p.initialRiskPct) > 0
        ? { initialRiskPct: Number(p.initialRiskPct) }
        : {}),
      ...(Number.isFinite(Number(p.protectedQty)) && Number(p.protectedQty) > 0
        ? { protectedQty: Math.min(qty, Number(p.protectedQty)) }
        : {}),
      ...(p.isHedge ? { isHedge: true } : {}),
      ...(p.execution && typeof p.execution === 'object'
        ? {
            execution: {
              mode: ['paper', 'bitget-demo'].includes(p.execution.mode) ? p.execution.mode : 'paper',
              ...(p.execution.orderId ? { orderId: String(p.execution.orderId).slice(0, 80) } : {}),
              ...(p.execution.clientOid ? { clientOid: String(p.execution.clientOid).slice(0, 64) } : {}),
              ...(p.execution.status ? { status: String(p.execution.status).slice(0, 24) } : {}),
            },
          }
        : {}),
      peakROE: Number.isFinite(Number(p.peakROE)) ? Number(p.peakROE) : 0,
      reversed: !!p.reversed,
      lastCheckedBar: Number.isFinite(Number(p.lastCheckedBar)) ? Number(p.lastCheckedBar) : 0,
      cfg: {
        margin: Number.isFinite(Number(cfg.margin)) ? Number(cfg.margin) : margin,
        lev: Number.isFinite(Number(cfg.lev)) ? Math.min(30, Math.max(1, Number(cfg.lev))) : 5,
        fee: Number.isFinite(Number(cfg.fee)) ? Math.min(0.01, Math.max(0, Number(cfg.fee))) : 0.0006,
        tp: Number.isFinite(Number(cfg.tp)) ? Math.min(0.2, Math.max(0.001, Number(cfg.tp))) : 0.005,
        sl: Number.isFinite(Number(cfg.sl)) ? Math.min(0.2, Math.max(0.001, Number(cfg.sl))) : 0.004,
        risk: Number.isFinite(Number(cfg.risk)) ? Math.min(50, Math.max(0.1, Number(cfg.risk))) : 2,
        target: Number.isFinite(Number(cfg.target)) ? Math.min(100, Math.max(0.1, Number(cfg.target))) : 5,
        early: Number.isFinite(Number(cfg.early)) ? Number(cfg.early) : 12,
        peak: Number.isFinite(Number(cfg.peak)) ? Number(cfg.peak) : 15,
        recover: Number.isFinite(Number(cfg.recover)) ? Number(cfg.recover) : 5,
        maxHold: Number.isFinite(Number(cfg.maxHold)) ? Math.max(0, Number(cfg.maxHold)) : 0,
        mode: cfg.mode === 'cross' ? 'cross' : 'isolated',
        protected: !!cfg.protected,
        manualProtection:
          cfg.manualProtection &&
          Number.isFinite(Number(cfg.manualProtection.stop)) &&
          Number.isFinite(Number(cfg.manualProtection.target))
            ? {
                stop: Number(cfg.manualProtection.stop),
                target: Number(cfg.manualProtection.target),
              }
            : undefined,
      },
    };
  };

  const positions = { Bot: null, 'Thủ công': null };
  if (src.positions && typeof src.positions === 'object') {
    positions.Bot = cleanPos(src.positions.Bot);
    positions['Thủ công'] = cleanPos(src.positions['Thủ công']);
    const hedgePos = cleanPos(src.positions.Hedge);
    if (hedgePos) positions.Hedge = hedgePos;
  } else if (src.pos) {
    const legacyPos = cleanPos(src.pos);
    if (legacyPos) positions[legacyPos.source] = legacyPos;
  }

  const rawLogs = Array.isArray(src.logs) ? src.logs : fallback.logs;
  const logs = rawLogs
    .filter((x) => x && typeof x === 'object' && Number.isFinite(Number(x.ts)))
    .slice(0, 5000)
    .map((x) => ({
      ts: Number(x.ts),
      session: x.session ?? 0,
      cycle: Number.isFinite(Number(x.cycle)) ? Number(x.cycle) : 0,
      source: x.source === 'Thủ công' ? 'Thủ công' : x.source === 'Hedge' ? 'Hedge' : 'Bot',
      symbol: ALLOWED_SYMBOLS.includes(x.symbol) ? x.symbol : pair,
      leverage: Number.isFinite(Number(x.leverage)) ? Number(x.leverage) : null,
      marginLimit: Number.isFinite(Number(x.marginLimit)) ? Number(x.marginLimit) : null,
      marginMode: x.marginMode === 'cross' ? 'cross' : 'isolated',
      event: String(x.event ?? '').slice(0, 120),
      side: x.side === 'SHORT' ? 'SHORT' : 'LONG',
      price: Number.isFinite(Number(x.price)) ? Number(x.price) : 0,
      qty: Number.isFinite(Number(x.qty)) ? Number(x.qty) : 0,
      fee: Number.isFinite(Number(x.fee)) ? Number(x.fee) : 0,
      pl: Number.isFinite(Number(x.pl)) ? Number(x.pl) : 0,
      ...(x.reason ? { reason: String(x.reason).slice(0, 220) } : {}),
    }));

  const rawStrat = src.strategy && typeof src.strategy === 'object' ? src.strategy : fallback.strategy;
  const strategy = {
    pair: ALLOWED_SYMBOLS.includes(rawStrat.pair) ? rawStrat.pair : pair,
    frame: ALLOWED_FRAMES.includes(rawStrat.frame) ? rawStrat.frame : frame,
    marginMode: rawStrat.marginMode === 'cross' ? 'cross' : marginMode,
    margin: Number.isFinite(Number(rawStrat.margin)) ? Math.min(base, Math.max(1, Number(rawStrat.margin))) : fallback.strategy.margin,
    lev: Number.isFinite(Number(rawStrat.lev)) ? Math.min(30, Math.max(1, Number(rawStrat.lev))) : fallback.strategy.lev,
    fee: Number.isFinite(Number(rawStrat.fee)) ? Math.min(0.005, Math.max(0, Number(rawStrat.fee))) : fallback.strategy.fee,
    tp: Number.isFinite(Number(rawStrat.tp)) ? Math.min(0.03, Math.max(0.002, Number(rawStrat.tp))) : fallback.strategy.tp,
    sl: Number.isFinite(Number(rawStrat.sl)) ? Math.min(0.03, Math.max(0.002, Number(rawStrat.sl))) : fallback.strategy.sl,
    risk: Number.isFinite(Number(rawStrat.risk)) ? Math.min(10, Math.max(0.5, Number(rawStrat.risk))) : fallback.strategy.risk,
    target: Number.isFinite(Number(rawStrat.target)) ? Math.min(30, Math.max(0.1, Number(rawStrat.target))) : fallback.strategy.target,
    early: Number.isFinite(Number(rawStrat.early)) ? Math.min(50, Math.max(5, Number(rawStrat.early))) : fallback.strategy.early,
    peak: Number.isFinite(Number(rawStrat.peak)) ? Math.min(50, Math.max(5, Number(rawStrat.peak))) : fallback.strategy.peak,
    recover: Number.isFinite(Number(rawStrat.recover)) ? Math.min(20, Math.max(1, Number(rawStrat.recover))) : fallback.strategy.recover,
    maxHold: Number.isFinite(Number(rawStrat.maxHold)) ? Math.min(240, Math.max(0, Number(rawStrat.maxHold))) : fallback.strategy.maxHold,
  };

  const rawMeta = src.botMeta && typeof src.botMeta === 'object' ? src.botMeta : fallback.botMeta;
  return {
    schemaVersion: APP_VERSION,
    base,
    cash,
    closed: Number.isFinite(Number(src.closed)) ? Math.max(0, Math.floor(Number(src.closed))) : fallback.closed,
    wins: Number.isFinite(Number(src.wins)) ? Math.max(0, Math.floor(Number(src.wins))) : fallback.wins,
    locked: !!src.locked,
    targetHit: !!src.targetHit,
    cycle: Number.isFinite(Number(src.cycle)) ? Math.max(0, Math.floor(Number(src.cycle))) : fallback.cycle,
    session: Number.isFinite(Number(src.session)) ? Number(src.session) : fallback.session,
    pair,
    frame,
    marginMode,
    positions,
    pendingCloseOrders: Array.isArray(src.pendingCloseOrders)
      ? src.pendingCloseOrders
          .filter(
            (o) =>
              o &&
              typeof o === 'object' &&
              typeof o.id === 'string' &&
              o.id.trim().length > 0 &&
              ['Bot', 'Thủ công', 'Hedge'].includes(o.source) &&
              [1, -1].includes(Number(o.side)) &&
              Number.isFinite(Number(o.qty)) &&
              Number(o.qty) > 0 &&
              Number.isFinite(Number(o.limitPrice)) &&
              Number(o.limitPrice) > 0
          )
          .slice(0, 50)
          .map((o) => ({
            id: String(o.id).trim().slice(0, 64),
            ...(typeof o.closeId === 'string' && o.closeId.trim()
              ? { closeId: String(o.closeId).trim().slice(0, 80) }
              : {}),
            ...(typeof o.clientOid === 'string' && o.clientOid.trim()
              ? { clientOid: String(o.clientOid).trim().slice(0, 64) }
              : {}),
            ...(typeof o.exchangeOrderId === 'string' && o.exchangeOrderId.trim()
              ? { exchangeOrderId: String(o.exchangeOrderId).trim().slice(0, 80) }
              : {}),
            ...(o.executionMode && ['paper', 'bitget-demo'].includes(o.executionMode)
              ? { executionMode: o.executionMode }
              : {}),
            source: o.source,
            side: Number(o.side),
            qty: Number(o.qty),
            ratio: Number.isFinite(Number(o.ratio)) && Number(o.ratio) > 0 && Number(o.ratio) <= 1
              ? Number(o.ratio)
              : null,
            limitPrice: Number(o.limitPrice),
            reduceOnly: true,
            createdAt: Number.isFinite(Number(o.createdAt)) ? Number(o.createdAt) : Date.now(),
            reason: String(o.reason ?? 'Đóng Limit Reduce-Only').slice(0, 200),
          }))
      : [],
    processedCloseIds: Array.isArray(src.processedCloseIds)
      ? [...new Set(
          src.processedCloseIds
            .filter((x) => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim().slice(0, 80))
        )].slice(-200)
      : [],
    logs,
    strategy,
    botMeta: {
      coolUntil: Number.isFinite(Number(rawMeta.coolUntil)) ? Number(rawMeta.coolUntil) : 0,
      lastBar: Number.isFinite(Number(rawMeta.lastBar)) ? Number(rawMeta.lastBar) : 0,
      lastSignal: Number.isFinite(Number(rawMeta.lastSignal)) ? Number(rawMeta.lastSignal) : 0,
      pending: [-1, 0, 1].includes(rawMeta.pending) ? rawMeta.pending : 0,
      signalSide: [-1, 0, 1].includes(rawMeta.signalSide) ? rawMeta.signalSide : 0,
      signalReason: String(rawMeta.signalReason ?? 'Chờ dữ liệu thị trường công khai').slice(0, 200),
      lastPrice: Number.isFinite(Number(rawMeta.lastPrice)) ? Number(rawMeta.lastPrice) : null,
      lastQuoteAt: Number.isFinite(Number(rawMeta.lastQuoteAt)) ? Number(rawMeta.lastQuoteAt) : null,
    },
    ...(src.chartLayout && typeof src.chartLayout === 'object' && !Array.isArray(src.chartLayout) && JSON.stringify(src.chartLayout).length <= 8192
      ? { chartLayout: JSON.parse(JSON.stringify(src.chartLayout)) }
      : fallback.chartLayout
        ? { chartLayout: fallback.chartLayout }
        : {}),
    guardian: {
      mode: ['manual', 'advisory', 'auto'].includes(src.guardian?.mode)
        ? src.guardian.mode
        : ['manual', 'advisory', 'auto'].includes(fallback.guardian?.mode)
          ? fallback.guardian.mode
          : 'advisory',
      // Smart Hedging remains strictly OFF by default until backtest & paper trading approval.
      hedgeEnabled: src.guardian?.hedgeEnabled === true,
    },
    updatedAt: Date.now(),
  };
}
