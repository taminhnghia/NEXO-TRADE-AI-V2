import {
  APP_VERSION,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  computeBotExecutionHealth,
} from './constants.js';
import '../../public/nexo-v8-engine.js';

const V8 = globalThis.NexoV8Engine;

export const SAFETY_FLAGS_DEFAULT = Object.freeze({
  PAPER_ONLY: true,
  LIVE_TRADING_ENABLED: false,
  MEMBER_LIVE_TRADING_ENABLED: false,
  COMMERCIAL_ENABLED: false,
  PUBLIC_REGISTRATION_ENABLED: false,
  SUBSCRIPTION_BILLING_ENABLED: false,
  PERFORMANCE_FEE_ENABLED: false,
  REFERRAL_ENABLED: false,
  AUTO_CAPITAL_TRANSFER_ENABLED: false,
  CAPITAL_REINVESTMENT_ENABLED: false,
  AUTO_CAPITAL_SCALING_ENABLED: false,
  DAILY_NET_PROFIT_TARGET_PERCENT: 5,
  PROFIT_TARGET_TYPE: 'MINIMUM_ASPIRATIONAL_TARGET',
  DAILY_PROFIT_HARD_CAP: null,
  CONTINUE_AFTER_TARGET_REACHED: true,
  FOUNDER_STRATEGY_RESEARCH_ENABLED: true,
  FORCE_TRADE_TO_REACH_TARGET: false,
  MARTINGALE_ENABLED: false,
  AUTO_LEVERAGE_INCREASE: false,
  AUTO_RISK_INCREASE: false,
  CAPITAL_GUARDIAN_OVERRIDE: false,
});

export function resolveSafetyFlags(env = process.env) {
  const boolOff = (key) => String(env?.[key] || 'false').trim().toLowerCase() === 'true';
  return {
    ...SAFETY_FLAGS_DEFAULT,
    // Hard server-enforced locks: never auto-unlock real money or transfers in V10.0 baseline.
    PAPER_ONLY: PAPER_ONLY,
    LIVE_TRADING_ENABLED: LIVE_TRADING_ENABLED,
    MEMBER_LIVE_TRADING_ENABLED: false,
    AUTO_CAPITAL_TRANSFER_ENABLED: false,
    CAPITAL_REINVESTMENT_ENABLED: false,
    AUTO_CAPITAL_SCALING_ENABLED: false,
    COMMERCIAL_ENABLED: boolOff('NEXO_ALLOW_COMMERCIAL_PREVIEW') ? false : false,
    PUBLIC_REGISTRATION_ENABLED: false,
    SUBSCRIPTION_BILLING_ENABLED: false,
    PERFORMANCE_FEE_ENABLED: false,
    REFERRAL_ENABLED: false,
    MARTINGALE_ENABLED: false,
    FORCE_TRADE_TO_REACH_TARGET: false,
    AUTO_LEVERAGE_INCREASE: false,
    AUTO_RISK_INCREASE: false,
    CAPITAL_GUARDIAN_OVERRIDE: false,
  };
}

export const RISK_PROFILES = Object.freeze({
  CAPITAL_PRESERVATION: {
    id: 'CAPITAL_PRESERVATION',
    nameVi: 'Bảo toàn vốn',
    nameEn: 'Capital Preservation',
    maxLossPerTradePct: 0.5,
    maxDailyLossPct: 1.5,
    maxWeeklyLossPct: 3.5,
    maxMonthlyLossPct: 6,
    maxDrawdownPct: 8,
    maxConsecutiveLosses: 2,
    maxLeverage: 5,
    maxConcurrentPositions: 1,
    maxExposureRatio: 2.5,
    maxMarginUtilizationPct: 40,
  },
  BALANCED: {
    id: 'BALANCED',
    nameVi: 'Cân bằng',
    nameEn: 'Balanced',
    maxLossPerTradePct: 1.0,
    maxDailyLossPct: 2.5,
    maxWeeklyLossPct: 6,
    maxMonthlyLossPct: 10,
    maxDrawdownPct: 12,
    maxConsecutiveLosses: 2,
    maxLeverage: 10,
    maxConcurrentPositions: 2,
    maxExposureRatio: 4.5,
    maxMarginUtilizationPct: 60,
  },
  ACTIVE: {
    id: 'ACTIVE',
    nameVi: 'Chủ động',
    nameEn: 'Active',
    maxLossPerTradePct: 1.5,
    maxDailyLossPct: 4.0,
    maxWeeklyLossPct: 8,
    maxMonthlyLossPct: 14,
    maxDrawdownPct: 16,
    maxConsecutiveLosses: 3,
    maxLeverage: 15,
    maxConcurrentPositions: 3,
    maxExposureRatio: 6.0,
    maxMarginUtilizationPct: 75,
  },
});

export function resolveRiskProfile(profileId = 'BALANCED', customOverrides = null) {
  const base = RISK_PROFILES[String(profileId || '').toUpperCase()] || RISK_PROFILES.BALANCED;
  if (!customOverrides || typeof customOverrides !== 'object') return { ...base };
  // Custom limits are strictly capped by platform ceilings — never allow bypass or higher risk for paid plans.
  const clamp = (val, min, max, fallback) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    ...base,
    id: 'CUSTOM',
    maxLossPerTradePct: clamp(customOverrides.maxLossPerTradePct, 0.25, 2.0, base.maxLossPerTradePct),
    maxDailyLossPct: clamp(customOverrides.maxDailyLossPct, 0.5, 5.0, base.maxDailyLossPct),
    maxWeeklyLossPct: clamp(customOverrides.maxWeeklyLossPct, 1.0, 10.0, base.maxWeeklyLossPct),
    maxMonthlyLossPct: clamp(customOverrides.maxMonthlyLossPct, 2.0, 16.0, base.maxMonthlyLossPct),
    maxDrawdownPct: clamp(customOverrides.maxDrawdownPct, 3.0, 20.0, base.maxDrawdownPct),
    maxConsecutiveLosses: Math.round(clamp(customOverrides.maxConsecutiveLosses, 1, 4, base.maxConsecutiveLosses)),
    maxLeverage: Math.round(clamp(customOverrides.maxLeverage, 1, 20, base.maxLeverage)),
    maxConcurrentPositions: Math.round(clamp(customOverrides.maxConcurrentPositions, 1, 4, base.maxConcurrentPositions)),
    maxExposureRatio: clamp(customOverrides.maxExposureRatio, 1, 8, base.maxExposureRatio),
    maxMarginUtilizationPct: clamp(customOverrides.maxMarginUtilizationPct, 10, 80, base.maxMarginUtilizationPct),
  };
}

export function detectBlackSwanConditions({
  atrPct = 0,
  spreadBps = 0,
  fundingRate = 0,
  quoteAgeMs = 0,
  exchangeHealthy = true,
  orderBookGapPct = 0,
} = {}) {
  const triggers = [];
  if (atrPct >= 4.0) triggers.push('EXTREME_VOLATILITY');
  if (spreadBps >= 50) triggers.push('ABNORMAL_SPREAD');
  if (Math.abs(fundingRate) >= 0.005) triggers.push('ABNORMAL_FUNDING');
  if (quoteAgeMs > 20_000) triggers.push('STALE_MARKET_DATA');
  if (!exchangeHealthy) triggers.push('EXCHANGE_OUTAGE');
  if (orderBookGapPct >= 1.5) triggers.push('ORDER_BOOK_GAP');
  return {
    triggered: triggers.length > 0,
    triggers,
    severity: triggers.length >= 2 ? 'CRITICAL' : triggers.length === 1 ? 'HIGH' : 'NONE',
  };
}

export function resolveDefensiveMode({
  locked = false,
  drawdownPct = 0,
  lossStreak = 0,
  driftLevel = 'NONE',
  blackSwan = false,
  profile = RISK_PROFILES.BALANCED,
} = {}) {
  if (locked || drawdownPct >= profile.maxDrawdownPct) return 'CAPITAL_LOCK';
  if (driftLevel === 'CRITICAL') return 'RESEARCH_ONLY';
  if (blackSwan || lossStreak >= profile.maxConsecutiveLosses || drawdownPct >= profile.maxDrawdownPct * 0.75) return 'DEFENSIVE';
  if (lossStreak >= 1 || driftLevel === 'WATCH' || drawdownPct >= profile.maxDrawdownPct * 0.5) return 'CAUTION';
  return 'NORMAL';
}

// Unified Seven-Layer Trade Approval — wraps V8.evaluateCapitalGuardian (single source of truth).
export function evaluateSevenLayerApproval({
  proposal = {},
  signal = {},
  regime = {},
  workspaceState = {},
  bot = {},
  profileId = 'BALANCED',
  customProfile = null,
  lossStats = {},
  schemaReady = true,
  driftLevel = 'NONE',
  blackSwanInput = {},
  liveTradingRequested = false,
  now = Date.now(),
} = {}) {
  const profile = resolveRiskProfile(profileId, customProfile);
  const blackSwan = detectBlackSwanConditions({
    atrPct: Number(blackSwanInput.atrPct ?? signal.atrPct ?? 0),
    spreadBps: Number(blackSwanInput.spreadBps ?? proposal.spreadBps ?? 2),
    fundingRate: Number(blackSwanInput.fundingRate ?? 0),
    quoteAgeMs: proposal.quoteTs ? Math.abs(now - Number(proposal.quoteTs)) : 0,
    exchangeHealthy: blackSwanInput.exchangeHealthy !== false,
    orderBookGapPct: Number(blackSwanInput.orderBookGapPct ?? 0),
  });

  const baseEq = Math.max(1, Number(workspaceState.base || 100));
  const curDrawdownPct = Number(lossStats.drawdownPct ?? Math.max(0, ((baseEq - Number(workspaceState.cash ?? baseEq)) / baseEq) * 100));
  const lossStreak = Number(lossStats.lossStreak ?? 0);
  const defensiveMode = resolveDefensiveMode({
    locked: Boolean(workspaceState.locked),
    drawdownPct: curDrawdownPct,
    lossStreak,
    driftLevel,
    blackSwan: blackSwan.triggered,
    profile,
  });

  const reduceOnly = proposal.reduceOnly === true;
  const gates = [];

  // Gate 1: Market Quality
  const marketIssues = [];
  if (!reduceOnly && blackSwan.triggered) marketIssues.push(...blackSwan.triggers);
  if (!reduceOnly && ['LOW_LIQUIDITY', 'UNCERTAIN'].includes(String(regime.regime || ''))) marketIssues.push(`REGIME_${regime.regime}`);
  gates.push({ layer: 1, name: 'Market Quality Gate', passed: marketIssues.length === 0, issues: marketIssues });

  // Gate 2: Strategy Validation
  const stratObj = V8.STRATEGY_REGISTRY.find((s) => s.id === (proposal.strategyId || signal.strategyId));
  const stratIssues = [];
  if (stratObj?.martingale) stratIssues.push('MARTINGALE_FORBIDDEN');
  if (!reduceOnly && stratObj?.status === 'RESEARCH_ONLY') stratIssues.push('STRATEGY_RESEARCH_ONLY');
  if (!reduceOnly && driftLevel === 'CRITICAL') stratIssues.push('STRATEGY_DRIFT_KILL_SWITCH');
  gates.push({ layer: 2, name: 'Strategy Validation Gate', passed: stratIssues.length === 0, issues: stratIssues });

  // Gate 3: Signal Confirmation
  const sigIssues = [];
  if (!reduceOnly && (!signal.direction || signal.direction === 'NO_TRADE')) sigIssues.push('NO_QUALIFIED_SIGNAL');
  if (!reduceOnly && signal.isCalibratedProbability === true && !signal.calibrationSource) sigIssues.push('UNCALIBRATED_PROBABILITY_CLAIM');
  gates.push({ layer: 3, name: 'Signal Confirmation Gate', passed: sigIssues.length === 0, issues: sigIssues });

  // Gate 4: Profit Expectancy
  const expIssues = [];
  const rr = proposal.expectedRR ?? signal.expectedRR;
  if (!reduceOnly && (rr == null || Number(rr) < 1.05)) expIssues.push('NEGATIVE_OR_THIN_NET_EXPECTANCY');
  gates.push({ layer: 4, name: 'Profit Expectancy Gate', passed: expIssues.length === 0, issues: expIssues });

  // Gate 5: Capital Risk
  const riskIssues = [];
  if (!reduceOnly && Number(lossStats.dailyLossPct || 0) >= profile.maxDailyLossPct) riskIssues.push('DAILY_LOSS_LIMIT');
  if (!reduceOnly && Number(lossStats.weeklyLossPct || 0) >= profile.maxWeeklyLossPct) riskIssues.push('WEEKLY_LOSS_LIMIT');
  if (!reduceOnly && Number(lossStats.monthlyLossPct || 0) >= profile.maxMonthlyLossPct) riskIssues.push('MONTHLY_LOSS_LIMIT');
  if (!reduceOnly && curDrawdownPct >= profile.maxDrawdownPct) riskIssues.push('MAX_ACCOUNT_DRAWDOWN');
  if (!reduceOnly && lossStreak >= profile.maxConsecutiveLosses) riskIssues.push('MAX_CONSECUTIVE_LOSSES');
  if (!reduceOnly && Number(proposal.riskPct || 0) > profile.maxLossPerTradePct) riskIssues.push('MAX_LOSS_PER_TRADE');
  if (!reduceOnly && ['CAPITAL_LOCK', 'RESEARCH_ONLY'].includes(defensiveMode)) riskIssues.push(`DEFENSIVE_${defensiveMode}`);
  gates.push({ layer: 5, name: 'Capital Risk Gate', passed: riskIssues.length === 0, issues: riskIssues });

  // Gate 6: Execution Safety
  const execIssues = [];
  if (liveTradingRequested) execIssues.push('LIVE_TRADING_DISABLED');
  if (!schemaReady && !reduceOnly) execIssues.push('DB_SCHEMA_MISSING');
  if (!reduceOnly && proposal.stopLoss == null) execIssues.push('MISSING_STOP_LOSS');
  gates.push({ layer: 6, name: 'Execution Safety Gate', passed: execIssues.length === 0, issues: execIssues });

  // Gate 7: Final Guardian Gate (single V8 Capital Guardian engine)
  const v8Guardian = V8.evaluateCapitalGuardian(
    { ...proposal, reduceOnly },
    workspaceState,
    bot,
    {
      liveTradingRequested,
      maxConcurrentPositions: profile.maxConcurrentPositions,
      maxLeverage: profile.maxLeverage,
      maxExposureRatio: profile.maxExposureRatio,
      maxMarginUtilizationPct: profile.maxMarginUtilizationPct,
      lossStreak,
      now,
    }
  );
  gates.push({
    layer: 7,
    name: 'Final Guardian Gate',
    passed: v8Guardian.approved,
    issues: v8Guardian.blocks,
  });

  const failedGates = gates.filter((g) => !g.passed);
  return {
    approved: failedGates.length === 0,
    overrideAllowed: false,
    profile,
    defensiveMode,
    blackSwan,
    gates,
    failedReasons: failedGates.flatMap((g) => g.issues),
    portfolio: v8Guardian.portfolio,
    checkedAt: now,
  };
}

// Tracks daily net return against the aspirational 5%+ target (NO hard cap, NO forced trade).
export function computeDailyTargetProgress(workspaceState = {}, now = Date.now()) {
  const logs = Array.isArray(workspaceState.logs) ? workspaceState.logs : [];
  const dayMs = 24 * 60 * 60 * 1000;
  const dayStart = Math.floor(now / dayMs) * dayMs;
  const refCapital = Math.max(1, Number(workspaceState.base || 100));
  const dailyRealizedLogs = logs.filter(
    (l) => l && Number(l.ts) >= dayStart && Number.isFinite(Number(l.pl))
  );
  const dailyNetPnl = dailyRealizedLogs.reduce((s, l) => s + Number(l.pl || 0), 0);
  const dailyNetPct = (dailyNetPnl / refCapital) * 100;
  const targetPct = SAFETY_FLAGS_DEFAULT.DAILY_NET_PROFIT_TARGET_PERCENT;

  return {
    targetPct,
    targetType: SAFETY_FLAGS_DEFAULT.PROFIT_TARGET_TYPE,
    hardCap: null,
    continueAfterTargetReached: true,
    forceTradeToReachTarget: false,
    referenceCapital: Number(refCapital.toFixed(2)),
    dailyRealizedPnl: Number(dailyNetPnl.toFixed(4)),
    dailyRealizedReturnPct: Number(dailyNetPct.toFixed(2)),
    targetReached: dailyNetPct >= targetPct,
    tradeCountToday: dailyRealizedLogs.length,
    disclaimer: 'Aspirational research target only. Never guaranteed and never forces trades or raises risk.',
  };
}

export function evaluateCapitalScaling({
  currentCapital = 100,
  proposedCapital = 100,
  maxApprovedCapital = 1000,
  corporateReserveHealthy = false,
  oosMetrics = {},
  slippageBps = 0,
  humanApproved = false,
  autoScalingEnabled = false,
} = {}) {
  const blockers = [];
  if (proposedCapital <= currentCapital) return { allowed: false, blockers: ['NO_INCREASE_REQUESTED'] };
  if (!autoScalingEnabled && !humanApproved) blockers.push('HUMAN_APPROVAL_REQUIRED');
  if (!corporateReserveHealthy) blockers.push('CORPORATE_RESERVE_INSUFFICIENT');
  if (proposedCapital > maxApprovedCapital) blockers.push('EXCEEDS_MAX_TRADING_CAPITAL');
  if (Number(oosMetrics.sampleSize || 0) < 30) blockers.push('INSUFFICIENT_OOS_SAMPLES');
  if (Number(oosMetrics.expectancy || 0) <= 0) blockers.push('NON_POSITIVE_OOS_EXPECTANCY');
  if (Number(oosMetrics.profitFactor || 0) < 1.2) blockers.push('LOW_PROFIT_FACTOR');
  if (Number(oosMetrics.maxDrawdownPct || 99) > 12) blockers.push('DRAWDOWN_TOO_HIGH');
  if (slippageBps > 20) blockers.push('EXCESSIVE_SLIPPAGE');

  return {
    allowed: blockers.length === 0,
    blockers,
    autoLeverageIncrease: false,
    currentCapital,
    proposedCapital,
    maxApprovedCapital,
  };
}

// Founder Strategy Lab: analyzes imported CSV/JSON Bitget trades strictly for research.
// Never treats unverified claims (e.g., 900% in 3 days) as default BOT expectation.
export function analyzeFounderTradeHistory(input, opts = {}) {
  let rows = [];
  if (Array.isArray(input)) {
    rows = input;
  } else if (typeof input === 'string' && input.trim()) {
    const trimmed = input.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) rows = parsed;
      } catch {
        return { ok: false, error: 'INVALID_JSON_INPUT', message: 'Dữ liệu JSON lịch sử giao dịch không hợp lệ.' };
      }
    } else {
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 2) {
        return { ok: false, error: 'INSUFFICIENT_ROWS', message: 'Cần ít nhất 1 dòng tiêu đề và 1 dòng giao dịch.' };
      }
      const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
      for (let i = 1; i < lines.length && i <= 5000; i++) {
        const vals = lines[i].split(',').map((v) => v.trim());
        const obj = {};
        headers.forEach((h, idx) => { obj[h] = vals[idx]; });
        rows.push(obj);
      }
    }
  }

  const normalized = [];
  for (const r of rows.slice(0, 5000)) {
    if (!r || typeof r !== 'object') continue;
    const pnl = Number(r.pnl ?? r.realizedpnl ?? r.profit ?? r.netpnl ?? r.pl ?? 0);
    const fee = Number(r.fee ?? r.fees ?? r.commission ?? 0);
    const margin = Number(r.margin ?? r.collateral ?? 0);
    const lev = Number(r.leverage ?? r.lev ?? 1);
    const holdMin = Number(r.holdminutes ?? r.holdingminutes ?? r.durationmin ?? 0);
    const mae = Number(r.mae ?? r.maxadverse ?? 0);
    const mfe = Number(r.mfe ?? r.maxfavorable ?? 0);
    const side = String(r.side ?? r.direction ?? 'LONG').toUpperCase().includes('SHORT') ? 'SHORT' : 'LONG';
    if (!Number.isFinite(pnl)) continue;
    normalized.push({
      symbol: String(r.symbol ?? r.pair ?? 'UNKNOWN').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16),
      side,
      pnl,
      fee: Number.isFinite(fee) ? Math.abs(fee) : 0,
      margin: Number.isFinite(margin) && margin > 0 ? margin : 0,
      leverage: Number.isFinite(lev) && lev > 0 ? Math.min(125, lev) : 1,
      holdMin: Number.isFinite(holdMin) && holdMin >= 0 ? holdMin : 0,
      mae: Number.isFinite(mae) ? mae : 0,
      mfe: Number.isFinite(mfe) ? mfe : 0,
    });
  }

  if (normalized.length === 0) {
    return { ok: false, error: 'NO_VALID_TRADES', message: 'Không tìm thấy giao dịch hợp lệ để phân tích.' };
  }

  const refCapital = Math.max(1, Number(opts.referenceCapital || 100));
  const netPnls = normalized.map((t) => t.pnl - t.fee);
  const metrics = V8.computeValidationMetrics(netPnls, refCapital);
  const totalFees = normalized.reduce((s, t) => s + t.fee, 0);
  const totalGrossPnl = normalized.reduce((s, t) => s + t.pnl, 0);
  const avgMargin = normalized.reduce((s, t) => s + t.margin, 0) / Math.max(1, normalized.filter((t) => t.margin > 0).length);
  const avgLev = normalized.reduce((s, t) => s + t.leverage, 0) / normalized.length;
  const avgHoldMin = normalized.reduce((s, t) => s + t.holdMin, 0) / normalized.length;
  const accountRoiPct = (metrics.netPnl / refCapital) * 100;
  const avgMarginRoePct = avgMargin > 0 ? ((metrics.netPnl / normalized.length) / avgMargin) * 100 : null;
  const longCount = normalized.filter((t) => t.side === 'LONG').length;
  const shortCount = normalized.length - longCount;

  return {
    ok: true,
    validationStatus: 'HYPOTHESIS_REQUIRING_OOS_VALIDATION',
    autoActivateInBot: false,
    tradeCount: normalized.length,
    longCount,
    shortCount,
    grossPnl: Number(totalGrossPnl.toFixed(4)),
    totalFees: Number(totalFees.toFixed(4)),
    netPnl: metrics.netPnl,
    accountRoiPct: Number(accountRoiPct.toFixed(2)),
    avgMarginRoePct: avgMarginRoePct != null ? Number(avgMarginRoePct.toFixed(2)) : null,
    avgLeverage: Number(avgLev.toFixed(2)),
    avgHoldingMinutes: Number(avgHoldMin.toFixed(1)),
    metrics,
    avgMAE: Number((normalized.reduce((s, t) => s + t.mae, 0) / normalized.length).toFixed(4)),
    avgMFE: Number((normalized.reduce((s, t) => s + t.mfe, 0) / normalized.length).toFixed(4)),
    noteVi: 'Kết quả phân tích lịch sử chỉ là giả thuyết nghiên cứu — bắt buộc kiểm định Out-of-Sample & Paper trước khi cân nhắc kích hoạt.',
    noteEn: 'Imported trade analysis is a research hypothesis only — OOS & Paper validation is mandatory before any deployment consideration.',
  };
}

export function buildCapitalShieldOverview({
  workspaceState = {},
  bot = {},
  profileId = 'BALANCED',
  schemaReady = true,
  now = Date.now(),
} = {}) {
  const flags = resolveSafetyFlags();
  const executionHealth = computeBotExecutionHealth(bot, now);
  const dailyTarget = computeDailyTargetProgress(workspaceState, now);
  const sevenLayerSample = evaluateSevenLayerApproval({
    proposal: {
      leverage: workspaceState.strategy?.lev || 5,
      notional: (workspaceState.strategy?.margin || 10) * (workspaceState.strategy?.lev || 5),
      stopLoss: workspaceState.botMeta?.lastPrice ? workspaceState.botMeta.lastPrice * 0.995 : null,
      expectedRR: null,
      riskPct: workspaceState.strategy?.risk || 1,
    },
    signal: { direction: 'NO_TRADE', signalScore: 0, isCalibratedProbability: false },
    regime: { regime: 'UNCERTAIN' },
    workspaceState,
    bot,
    profileId,
    schemaReady,
    now,
  });

  return {
    ok: true,
    version: APP_VERSION,
    flags,
    dailyTarget,
    riskProfiles: RISK_PROFILES,
    sevenLayerCheck: sevenLayerSample,
    executionHealth,
    serverNow: now,
  };
}
