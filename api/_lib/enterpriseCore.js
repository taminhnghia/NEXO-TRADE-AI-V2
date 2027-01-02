import { resolveSafetyFlags } from './capitalShield.js';

// Integer minor-unit helpers (cents / 1e-4 precision) to avoid raw floating-point billing drift.
const SCALE = 10_000;
export const toMinor = (v) => Math.round((Number(v) || 0) * SCALE);
export const fromMinor = (m) => Number(((Number(m) || 0) / SCALE).toFixed(4));

export const EIGHT_CORE_PILLARS = Object.freeze([
  { id: 'intelligence', index: 1, name: 'NEXO Intelligence', priority: 'P1', status: 'IMPLEMENTED', modules: '1–18, 25–30' },
  { id: 'quant_lab', index: 2, name: 'NEXO Quant Lab', priority: 'P1', status: 'IMPLEMENTED', modules: '19–24, 125' },
  { id: 'autonomous_trader', index: 3, name: 'NEXO Autonomous Trader', priority: 'P0', status: 'IMPLEMENTED_PAPER_DEMO', modules: '31–44, 72–76' },
  { id: 'capital_guardian', index: 4, name: 'NEXO Capital Guardian (Shield 360°)', priority: 'P0', status: 'IMPLEMENTED', modules: '45–54, CS-01–20' },
  { id: 'membership', index: 5, name: 'NEXO Membership', priority: 'P3', status: 'SCAFFOLDED_LOCKED', modules: '55–64, 77–80' },
  { id: 'performance_economy', index: 6, name: 'NEXO Performance Economy', priority: 'P3', status: 'SCAFFOLDED_LOCKED', modules: '65–71, 88–96' },
  { id: 'smart_treasury', index: 7, name: 'NEXO Smart Treasury & Flywheel', priority: 'P4', status: 'IMPLEMENTED_SIMULATION', modules: '111–120' },
  { id: 'command_center', index: 8, name: 'NEXO Command Center (CMS)', priority: 'P4', status: 'IMPLEMENTED_LOCKED', modules: '81–87, 121–144' },
]);

export const ROLES = Object.freeze([
  'SUPER_ADMIN',
  'PLATFORM_ADMIN',
  'FINANCE_ADMIN',
  'RISK_MANAGER',
  'STRATEGY_RESEARCHER',
  'COMPLIANCE_OFFICER',
  'CUSTOMER_SUPPORT',
  'MEMBER',
  'GUEST',
]);

export const ROLE_PERMISSIONS = Object.freeze({
  SUPER_ADMIN: ['admin:read', 'admin:write', 'treasury:read', 'treasury:propose', 'treasury:approve', 'cms:write', 'risk:write', 'emergency:trigger', 'member:read', 'billing:read', 'infra:read'],
  PLATFORM_ADMIN: ['admin:read', 'cms:write', 'member:read', 'infra:read', 'emergency:pause_new'],
  FINANCE_ADMIN: ['admin:read', 'treasury:read', 'treasury:propose', 'billing:read', 'finance:report'],
  RISK_MANAGER: ['admin:read', 'risk:write', 'emergency:pause_new', 'infra:read'],
  STRATEGY_RESEARCHER: ['admin:read', 'research:read', 'research:write'],
  COMPLIANCE_OFFICER: ['admin:read', 'compliance:read', 'compliance:write', 'member:read'],
  CUSTOMER_SUPPORT: ['support:read', 'support:reply', 'member:basic_read'],
  MEMBER: ['member:self', 'paper:trade'],
  GUEST: ['public:read'],
});

// Least-privilege server-side RBAC check. Note: NO admin role implicitly grants API secret access or trading on member accounts.
export function authorizeAction(role, permission) {
  if (permission === 'member:api_secret' || permission === 'member:trade_on_behalf') {
    return { allowed: false, reason: 'FORBIDDEN_FOR_ALL_ADMIN_ROLES' };
  }
  const perms = ROLE_PERMISSIONS[String(role || 'GUEST').toUpperCase()] || [];
  const allowed = perms.includes(permission);
  return { allowed, reason: allowed ? 'OK' : 'INSUFFICIENT_ROLE_PERMISSION' };
}

export function assertTenantAccess({ actorRole, actorTenantId, targetTenantId }) {
  if (!actorTenantId || !targetTenantId) return { allowed: false, reason: 'MISSING_TENANT_ID' };
  if (String(actorTenantId) === String(targetTenantId)) return { allowed: true, reason: 'SAME_TENANT' };
  if (['SUPER_ADMIN', 'COMPLIANCE_OFFICER', 'RISK_MANAGER'].includes(String(actorRole || '').toUpperCase())) {
    return { allowed: true, reason: 'SCOPED_SUPERVISION_ONLY', readOnly: true };
  }
  return { allowed: false, reason: 'CROSS_TENANT_FORBIDDEN' };
}

// Config-driven membership plans (reference values, never hardcoded entitlement bypass).
export const DEFAULT_MEMBERSHIP_PLANS = Object.freeze([
  {
    id: 'FREE',
    name: 'NEXO FREE',
    currency: 'VND',
    monthlyPrice: 0,
    performanceFeeRefPct: 0,
    maxSymbols: 3,
    features: ['basic_chart', 'basic_indicators', 'paper_trading', 'market_overview', 'limited_radar', 'basic_journal'],
    active: true,
    version: '1.0',
  },
  {
    id: 'PRO',
    name: 'NEXO PRO',
    currency: 'VND',
    monthlyPrice: 299000,
    performanceFeeRefPct: 0,
    maxSymbols: 10,
    features: ['advanced_chart', 'advanced_indicators', 'full_radar', 'ai_copilot', 'standard_bot_sim', 'strategy_analysis', 'advanced_reports'],
    active: true,
    version: '1.0',
  },
  {
    id: 'AI_ELITE',
    name: 'NEXO AI ELITE',
    currency: 'VND',
    monthlyPrice: 599000,
    performanceFeeRefPct: 15,
    maxSymbols: 25,
    features: ['advanced_bot_sim', 'multi_strategy', 'capital_guardian', 'strategy_lab', 'trade_replay', 'priority_support'],
    active: true,
    version: '1.0',
  },
  {
    id: 'PRIVATE',
    name: 'NEXO PRIVATE',
    currency: 'VND',
    monthlyPrice: 999000,
    performanceFeeRefPct: 10,
    maxSymbols: 50,
    features: ['portfolio_intelligence', 'premium_research', 'custom_dashboard', 'advanced_risk_config', 'priority_research'],
    active: true,
    version: '1.0',
  },
]);

export const SUBSCRIPTION_STATES = Object.freeze([
  'FREE', 'TRIAL', 'ACTIVE', 'PAYMENT_PENDING', 'PAST_DUE', 'GRACE_PERIOD', 'SUSPENDED', 'CANCELLED', 'EXPIRED',
]);

export function checkFeatureEntitlement({ planId = 'FREE', subscriptionState = 'FREE', feature = 'paper_trading', flags = resolveSafetyFlags() } = {}) {
  // Protective exit / history export remain ALWAYS allowed regardless of subscription expiry!
  if (['protective_close', 'view_history', 'export_data', 'stop_bot'].includes(feature)) {
    return { allowed: true, reason: 'SAFETY_ALWAYS_ALLOWED' };
  }
  if (feature === 'live_trading' && !flags.LIVE_TRADING_ENABLED) return { allowed: false, reason: 'LIVE_TRADING_DISABLED' };
  if (feature === 'member_live_trading' && !flags.MEMBER_LIVE_TRADING_ENABLED) return { allowed: false, reason: 'MEMBER_LIVE_TRADING_DISABLED' };
  if (feature === 'performance_fee' && !flags.PERFORMANCE_FEE_ENABLED) return { allowed: false, reason: 'PERFORMANCE_FEE_DISABLED' };

  const activeStates = new Set(['FREE', 'TRIAL', 'ACTIVE', 'GRACE_PERIOD']);
  if (!activeStates.has(String(subscriptionState || '').toUpperCase())) {
    return { allowed: false, reason: `SUBSCRIPTION_${subscriptionState}_NO_NEW_RISK` };
  }
  const order = ['FREE', 'PRO', 'AI_ELITE', 'PRIVATE'];
  const idx = order.indexOf(String(planId || 'FREE').toUpperCase());
  const unlocked = new Set();
  for (let i = 0; i <= Math.max(0, idx); i++) {
    const plan = DEFAULT_MEMBERSHIP_PLANS[i];
    if (plan) plan.features.forEach((f) => unlocked.add(f));
  }
  return unlocked.has(feature)
    ? { allowed: true, reason: 'PLAN_ENTITLED' }
    : { allowed: false, reason: 'UPGRADE_REQUIRED' };
}

// Decimal-safe High-Water Mark Performance Fee Engine with cash-flow adjustment & strict attribution.
export function calculatePerformanceFee({
  openingEquity = 0,
  closingEquity = 0,
  deposits = 0,
  withdrawals = 0,
  previousHwm = 0,
  feeRatePct = 15,
  tradingFees = 0,
  fundingFees = 0,
  unrealizedPnl = 0,
  includeUnrealized = false,
  reconciled = true,
  attributionSource = 'NEXO_BOT',
  alreadyCrystallizedPeriod = false,
  flags = resolveSafetyFlags(),
} = {}) {
  const ELIGIBLE_SOURCES = new Set(['NEXO_BOT', 'MANUAL_VIA_NEXO']);
  if (alreadyCrystallizedPeriod) return { ok: false, fee: 0, reason: 'ALREADY_CRYSTALLIZED', adjustedHwm: previousHwm };
  if (!reconciled) return { ok: false, fee: 0, reason: 'PENDING_RECONCILIATION', adjustedHwm: previousHwm };
  if (!ELIGIBLE_SOURCES.has(String(attributionSource || '').toUpperCase())) {
    return { ok: true, fee: 0, eligibleProfit: 0, reason: 'NON_ATTRIBUTABLE_SOURCE', adjustedHwm: previousHwm };
  }

  const mOpen = toMinor(openingEquity);
  const mClose = toMinor(closingEquity);
  const mDep = Math.max(0, toMinor(deposits));
  const mWdr = Math.max(0, toMinor(withdrawals));
  const mFees = Math.max(0, toMinor(tradingFees)) + toMinor(fundingFees);
  const mUnreal = toMinor(unrealizedPnl);

  // Adjusted High-Water Mark prevents treating deposits as profit or withdrawals as losses.
  const baseHwmMinor = previousHwm > 0 ? toMinor(previousHwm) : mOpen;
  const adjustedHwmMinor = Math.max(0, baseHwmMinor + mDep - mWdr);

  // Exclude unrealized P/L by default unless explicitly permitted by policy.
  const eligibleClosingMinor = mClose - (includeUnrealized ? 0 : mUnreal) - mFees;
  const newProfitMinor = Math.max(0, eligibleClosingMinor - adjustedHwmMinor);
  const safeRatePct = Math.min(30, Math.max(0, Number(feeRatePct) || 0));
  const feeMinor = Math.round((newProfitMinor * safeRatePct) / 100);
  const nextHwmMinor = Math.max(adjustedHwmMinor, eligibleClosingMinor);

  return {
    ok: true,
    simulatedOnly: !flags.PERFORMANCE_FEE_ENABLED,
    fee: fromMinor(feeMinor),
    eligibleProfit: fromMinor(newProfitMinor),
    previousHwm: fromMinor(baseHwmMinor),
    adjustedHwm: fromMinor(adjustedHwmMinor),
    nextHwm: fromMinor(nextHwmMinor),
    feeRatePct: safeRatePct,
    attributionSource,
    reason: newProfitMinor > 0 ? 'ELIGIBLE_NEW_HIGH_WATER_MARK' : 'BELOW_ADJUSTED_HWM',
  };
}

export const TREASURY_FUND_IDS = Object.freeze([
  'OPERATING_TREASURY',
  'TAX_RESERVE',
  'REFUND_RESERVE',
  'EMERGENCY_RESERVE',
  'DEVELOPMENT_FUND',
  'MARKETING_FUND',
  'PROPRIETARY_TRADING_FUND',
  'RETAINED_EARNINGS',
]);

export function createTreasurySnapshot(overrides = {}) {
  const funds = TREASURY_FUND_IDS.map((id) => {
    const raw = overrides[id] || {};
    const opening = toMinor(raw.opening ?? 0);
    const inflow = toMinor(raw.inflow ?? 0);
    const outflow = toMinor(raw.outflow ?? 0);
    const reserved = toMinor(raw.reserved ?? 0);
    const available = Math.max(0, opening + inflow - outflow - reserved);
    return {
      id,
      openingBalance: fromMinor(opening),
      inflow: fromMinor(inflow),
      outflow: fromMinor(outflow),
      reservedBalance: fromMinor(reserved),
      availableBalance: fromMinor(available),
      pendingAllocation: fromMinor(raw.pendingAllocation ?? 0),
      approvedAllocation: fromMinor(raw.approvedAllocation ?? 0),
    };
  });
  return {
    segregatedFromCustomerFunds: true,
    fixedCapitalDefault: true,
    funds,
    totalCorporateCash: fromMinor(funds.reduce((s, f) => s + toMinor(f.availableBalance) + toMinor(f.reservedBalance), 0)),
    tradingFundBalance: funds.find((f) => f.id === 'PROPRIETARY_TRADING_FUND')?.availableBalance || 0,
    emergencyReserveBalance: funds.find((f) => f.id === 'EMERGENCY_RESERVE')?.availableBalance || 0,
    operatingReserveBalance: funds.find((f) => f.id === 'OPERATING_TREASURY')?.availableBalance || 0,
  };
}

export function proposeCapitalAllocation({
  netVerifiedCashFlow = 0,
  taxDue = 0,
  operatingDue = 0,
  refundReserveDue = 0,
  emergencyReserveBalance = 0,
  minEmergencyReserve = 0,
  ratios = { proprietaryTradingPct: 40, corporateReservePct: 30, businessGrowthPct: 30 },
  proposedBy = 'owner',
  isAiActor = false,
  flags = resolveSafetyFlags(),
} = {}) {
  const blockers = [];
  if (isAiActor) blockers.push('AI_CANNOT_SELF_APPROVE_OR_TRANSFER');
  const p = Number(ratios.proprietaryTradingPct ?? 0);
  const r = Number(ratios.corporateReservePct ?? 0);
  const g = Number(ratios.businessGrowthPct ?? 0);
  const sum = Number((p + r + g).toFixed(4));
  const paused = sum === 0;
  if (!paused && Math.abs(sum - 100) > 0.001) {
    blockers.push(`ALLOCATION_SUM_MUST_BE_100 (got ${sum})`);
  }
  if (p < 0 || r < 0 || g < 0) blockers.push('NEGATIVE_RATIO_FORBIDDEN');
  if (emergencyReserveBalance < minEmergencyReserve) blockers.push('EMERGENCY_RESERVE_BELOW_MINIMUM');

  const distributableMinor = Math.max(
    0,
    toMinor(netVerifiedCashFlow) - toMinor(taxDue) - toMinor(operatingDue) - toMinor(refundReserveDue)
  );
  if (distributableMinor <= 0) blockers.push('NO_POSITIVE_DISTRIBUTABLE_CASHFLOW');

  return {
    ok: blockers.length === 0,
    status: blockers.length === 0 ? 'PENDING_APPROVAL' : 'REJECTED',
    autoExecuted: false,
    requiresMakerChecker: true,
    reinvestmentLockedByFlag: !flags.CAPITAL_REINVESTMENT_ENABLED,
    autoTransferLockedByFlag: !flags.AUTO_CAPITAL_TRANSFER_ENABLED,
    proposedBy,
    blockers,
    distributableCash: fromMinor(distributableMinor),
    allocations: paused
      ? { proprietaryTrading: 0, corporateReserve: 0, businessGrowth: 0 }
      : {
          proprietaryTrading: fromMinor(Math.round((distributableMinor * p) / 100)),
          corporateReserve: fromMinor(Math.round((distributableMinor * r) / 100)),
          businessGrowth: fromMinor(Math.round((distributableMinor * g) / 100)),
        },
  };
}

export function transitionAllocationStatus({ currentStatus, nextStatus, actorId, proposerId, isAiActor = false, actorRole = 'GUEST' } = {}) {
  const allowed = {
    DRAFT: ['PENDING_APPROVAL', 'CANCELLED'],
    PENDING_APPROVAL: ['APPROVED', 'REJECTED', 'CANCELLED'],
    APPROVED: ['EXECUTED', 'CANCELLED'],
    EXECUTED: ['RECONCILED'],
    REJECTED: [],
    RECONCILED: [],
    CANCELLED: [],
  };
  if (!allowed[currentStatus]?.includes(nextStatus)) {
    return { ok: false, error: 'INVALID_STATUS_TRANSITION' };
  }
  if (nextStatus === 'APPROVED' || nextStatus === 'EXECUTED') {
    if (isAiActor) return { ok: false, error: 'AI_APPROVAL_FORBIDDEN' };
    if (!authorizeAction(actorRole, 'treasury:approve').allowed) return { ok: false, error: 'APPROVAL_ROLE_REQUIRED' };
    if (actorId && proposerId && actorId === proposerId) return { ok: false, error: 'MAKER_CHECKER_SAME_ACTOR' };
  }
  return { ok: true, status: nextStatus };
}

export function simulateCapitalGrowth({
  initialCapital = 1000,
  months = 12,
  monthlySubRevenue = 0,
  monthlyPerfFee = 0,
  monthlyExpenses = 0,
  reinvestPct = 0,
  scenario = 'BASE', // ADVERSE | BASE | FAVORABLE
} = {}) {
  const sc = String(scenario || 'BASE').toUpperCase();
  const monthlyReturn = sc === 'ADVERSE' ? -0.04 : sc === 'FAVORABLE' ? 0.05 : 0.0;
  let tradingCap = toMinor(Math.max(0, initialCapital));
  let reserve = 0;
  const timeline = [];
  const safeMonths = Math.min(60, Math.max(1, Math.round(months)));
  const rPct = Math.min(100, Math.max(0, Number(reinvestPct) || 0));

  for (let m = 1; m <= safeMonths; m++) {
    const netBiz = toMinor(monthlySubRevenue) + toMinor(monthlyPerfFee) - toMinor(monthlyExpenses);
    if (netBiz > 0) {
      const toTrade = Math.round((netBiz * rPct) / 100);
      tradingCap += toTrade;
      reserve += netBiz - toTrade;
    } else {
      reserve += netBiz;
    }
    const tradePnl = Math.round(tradingCap * monthlyReturn);
    tradingCap = Math.max(0, tradingCap + tradePnl);
    timeline.push({
      month: m,
      tradingCapital: fromMinor(tradingCap),
      corporateReserve: fromMinor(reserve),
      total: fromMinor(tradingCap + reserve),
    });
  }
  return {
    scenario: sc,
    simulatedOnly: true,
    guaranteed: false,
    endingTradingCapital: fromMinor(tradingCap),
    endingCorporateReserve: fromMinor(reserve),
    endingTotal: fromMinor(tradingCap + reserve),
    timeline,
    disclaimer: 'Hypothetical simulation only — zero guarantee of future returns or revenue.',
  };
}

export const CMS_BLOCK_TYPES = Object.freeze([
  'HERO', 'TEXT', 'IMAGE', 'VIDEO', 'FEATURE_GRID', 'PRICING_TABLE',
  'FAQ', 'CTA', 'STATISTICS', 'TESTIMONIALS', 'PERFORMANCE_CHART',
  'RISK_DISCLOSURE', 'CONTACT_FORM',
]);

export function createDefaultCmsPages() {
  return [
    {
      slug: '/',
      titleVi: 'Trang chủ — NEXO TRADE AI',
      titleEn: 'Home — NEXO TRADE AI',
      status: 'PUBLISHED',
      version: 1,
      blocks: ['HERO', 'FEATURE_GRID', 'RISK_DISCLOSURE', 'CTA'],
      seoTitle: 'NEXO Trade AI — Simple Outside. Intelligent Inside.',
      seoDescription: 'Autonomous trading research, Capital Shield 360°, and transparent simulation.',
      verifiedDataOnly: true,
      history: [{ version: 1, status: 'PUBLISHED', note: 'Initial baseline page' }],
    },
    {
      slug: '/pricing',
      titleVi: 'Bảng giá & Gói thành viên',
      titleEn: 'Pricing & Membership Plans',
      status: 'DRAFT',
      version: 1,
      blocks: ['PRICING_TABLE', 'FAQ', 'RISK_DISCLOSURE'],
      seoTitle: 'NEXO Membership Plans',
      seoDescription: 'Configurable software plans (commercial registration locked by server flags).',
      verifiedDataOnly: true,
      history: [{ version: 1, status: 'DRAFT', note: 'Commercial lock active' }],
    },
    {
      slug: '/transparency',
      titleVi: 'Minh bạch hiệu suất',
      titleEn: 'Performance Transparency',
      status: 'DRAFT',
      version: 1,
      blocks: ['PERFORMANCE_CHART', 'STATISTICS', 'RISK_DISCLOSURE'],
      seoTitle: 'NEXO Verified Performance',
      seoDescription: 'Strictly separated Backtest, Paper, Demo, and Live data.',
      verifiedDataOnly: true,
      history: [{ version: 1, status: 'DRAFT', note: 'Awaiting live verified sample' }],
    },
  ];
}

export const EMERGENCY_CONTROLS_DEFAULT = Object.freeze({
  pauseOwnerBot: false,
  pauseMemberNewEntries: true,
  disableStrategy: false,
  freezeCapitalAllocation: true,
  suspendCommercialRegistration: true,
  disableBilling: true,
  disablePerformanceFee: true,
  platformEmergencyStop: false,
});

const SECRET_KEY_PATTERN = /secret|pass|token|key|cookie|auth|credential|dsn|database_url/i;

export function scrubSecrets(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(scrubSecrets);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = SECRET_KEY_PATTERN.test(k) ? '[REDACTED]' : (typeof v === 'object' ? scrubSecrets(v) : v);
  }
  return out;
}

export function buildAuditEntry({
  actor = 'system',
  role = 'SUPER_ADMIN',
  action = 'UNKNOWN',
  target = 'platform',
  previousValue = null,
  newValue = null,
  reason = '',
  approvalStatus = 'RECORDED',
  correlationId = null,
  now = Date.now(),
} = {}) {
  return {
    actor: String(actor).slice(0, 80),
    role: String(role).slice(0, 40),
    action: String(action).slice(0, 80),
    target: String(target).slice(0, 80),
    previousValue: scrubSecrets(previousValue),
    newValue: scrubSecrets(newValue),
    timestamp: now,
    reason: String(reason || '').slice(0, 240),
    approvalStatus: String(approvalStatus).slice(0, 40),
    correlationId: correlationId || `aud_${now}`,
    immutable: true,
  };
}
