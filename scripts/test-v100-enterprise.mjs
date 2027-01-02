import assert from 'node:assert/strict';
import fs from 'node:fs';
import { APP_VERSION, LIVE_TRADING_ENABLED, PAPER_ONLY, defaultWorkspaceState } from '../api/_lib/constants.js';
import { createSessionToken, hashToken } from '../api/_lib/auth.js';
import { createStorage } from '../api/_lib/storage.js';
import { createBotHandler } from '../api/bot.js';
import {
  analyzeFounderTradeHistory,
  computeDailyTargetProgress,
  detectBlackSwanConditions,
  evaluateCapitalScaling,
  evaluateSevenLayerApproval,
  resolveDefensiveMode,
  resolveRiskProfile,
  resolveSafetyFlags,
} from '../api/_lib/capitalShield.js';
import {
  DEFAULT_MEMBERSHIP_PLANS,
  EIGHT_CORE_PILLARS,
  TREASURY_FUND_IDS,
  assertTenantAccess,
  authorizeAction,
  buildAuditEntry,
  calculatePerformanceFee,
  checkFeatureEntitlement,
  createDefaultCmsPages,
  createTreasurySnapshot,
  proposeCapitalAllocation,
  simulateCapitalGrowth,
  transitionAllocationStatus,
} from '../api/_lib/enterpriseCore.js';

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    end(payload) { this.body = typeof payload === 'string' ? JSON.parse(payload) : payload; },
  };
}

async function run() {
  const now = 1_766_000_000_000;

  // 1. Version, 4 API files, and ALL safety flags locked
  assert.equal(APP_VERSION, '10.0.0');
  assert.equal(PAPER_ONLY, true);
  assert.equal(LIVE_TRADING_ENABLED, false);
  assert.deepEqual(fs.readdirSync('api').filter((f) => f.endsWith('.js')).sort(), ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);

  const flags = resolveSafetyFlags();
  assert.equal(flags.LIVE_TRADING_ENABLED, false);
  assert.equal(flags.MEMBER_LIVE_TRADING_ENABLED, false);
  assert.equal(flags.COMMERCIAL_ENABLED, false);
  assert.equal(flags.PUBLIC_REGISTRATION_ENABLED, false);
  assert.equal(flags.SUBSCRIPTION_BILLING_ENABLED, false);
  assert.equal(flags.PERFORMANCE_FEE_ENABLED, false);
  assert.equal(flags.AUTO_CAPITAL_TRANSFER_ENABLED, false);
  assert.equal(flags.CAPITAL_REINVESTMENT_ENABLED, false);
  assert.equal(flags.AUTO_CAPITAL_SCALING_ENABLED, false);
  assert.equal(flags.DAILY_NET_PROFIT_TARGET_PERCENT, 5);
  assert.equal(flags.DAILY_PROFIT_HARD_CAP, null);
  assert.equal(flags.CONTINUE_AFTER_TARGET_REACHED, true);
  assert.equal(flags.FORCE_TRADE_TO_REACH_TARGET, false);
  assert.equal(flags.MARTINGALE_ENABLED, false);
  assert.equal(flags.CAPITAL_GUARDIAN_OVERRIDE, false);
  assert.equal(EIGHT_CORE_PILLARS.length, 8);

  // 2. Capital Shield 360°: 7-layer gate, Black Swan, Defensive Mode, Risk Profile capping
  const cappedProfile = resolveRiskProfile('CUSTOM', { maxLeverage: 100, maxLossPerTradePct: 50, maxDrawdownPct: 99 });
  assert.ok(cappedProfile.maxLeverage <= 20, 'Custom leverage must be capped');
  assert.ok(cappedProfile.maxLossPerTradePct <= 2.0, 'Custom per-trade risk must be capped');
  assert.ok(cappedProfile.maxDrawdownPct <= 20.0, 'Custom max DD must be capped');

  const swan = detectBlackSwanConditions({ atrPct: 5.2, spreadBps: 65, fundingRate: 0.01 });
  assert.equal(swan.triggered, true);
  assert.equal(swan.severity, 'CRITICAL');
  assert.equal(resolveDefensiveMode({ locked: true }), 'CAPITAL_LOCK');
  assert.equal(resolveDefensiveMode({ driftLevel: 'CRITICAL' }), 'RESEARCH_ONLY');
  assert.equal(resolveDefensiveMode({ blackSwan: true }), 'DEFENSIVE');

  const sevenBlocked = evaluateSevenLayerApproval({
    proposal: { leverage: 25, notional: 600, riskPct: 3, stopLoss: null },
    signal: { direction: 'NO_TRADE', expectedRR: 0.6 },
    regime: { regime: 'LOW_LIQUIDITY' },
    workspaceState: { ...defaultWorkspaceState(now), locked: true },
    liveTradingRequested: true,
    now,
  });
  assert.equal(sevenBlocked.approved, false);
  assert.equal(sevenBlocked.overrideAllowed, false);
  assert.equal(sevenBlocked.gates.length, 7);

  // Daily 5%+ target continues without hard cap or forced trades
  const wsTarget = defaultWorkspaceState(now);
  wsTarget.base = 100;
  wsTarget.logs = [{ ts: now, pl: 8.5 }];
  const dt = computeDailyTargetProgress(wsTarget, now);
  assert.equal(dt.targetReached, true);
  assert.equal(dt.dailyRealizedReturnPct, 8.5);
  assert.equal(dt.hardCap, null);
  assert.equal(dt.continueAfterTargetReached, true);
  assert.equal(dt.forceTradeToReachTarget, false);

  // 3. Capital Scaling Intelligence rejects unsafe scaling
  const scaleDeny = evaluateCapitalScaling({
    currentCapital: 100,
    proposedCapital: 500,
    maxApprovedCapital: 1000,
    corporateReserveHealthy: false,
    oosMetrics: { sampleSize: 10, expectancy: -0.1, profitFactor: 0.9, maxDrawdownPct: 18 },
    slippageBps: 25,
    humanApproved: false,
  });
  assert.equal(scaleDeny.allowed, false);
  assert.ok(scaleDeny.blockers.includes('HUMAN_APPROVAL_REQUIRED'));
  assert.ok(scaleDeny.blockers.includes('CORPORATE_RESERVE_INSUFFICIENT'));
  assert.ok(scaleDeny.blockers.includes('INSUFFICIENT_OOS_SAMPLES'));

  // 4. Founder Strategy Lab distinguishes Account ROI vs Margin ROE & includes losses
  const csv = 'symbol,side,pnl,fee,margin,leverage,holdminutes,mae,mfe\nBTCUSDT,LONG,20,1,50,5,60,-2,24\nETHUSDT,SHORT,-5,1,50,5,20,-6,1';
  const lab = analyzeFounderTradeHistory(csv, { referenceCapital: 100 });
  assert.equal(lab.ok, true);
  assert.equal(lab.validationStatus, 'HYPOTHESIS_REQUIRING_OOS_VALIDATION');
  assert.equal(lab.autoActivateInBot, false);
  assert.equal(lab.netPnl, 13);
  assert.equal(lab.accountRoiPct, 13);
  assert.equal(lab.avgMarginRoePct, 13);

  // 5. RBAC, Tenant Isolation & Protective Exit on Expired Subscription
  assert.equal(authorizeAction('SUPER_ADMIN', 'member:api_secret').allowed, false);
  assert.equal(authorizeAction('SUPER_ADMIN', 'member:trade_on_behalf').allowed, false);
  assert.equal(authorizeAction('CUSTOMER_SUPPORT', 'treasury:approve').allowed, false);
  assert.equal(authorizeAction('MEMBER', 'admin:read').allowed, false);
  assert.equal(assertTenantAccess({ actorRole: 'MEMBER', actorTenantId: 'm1', targetTenantId: 'm2' }).allowed, false);
  assert.equal(checkFeatureEntitlement({ planId: 'PRO', subscriptionState: 'EXPIRED', feature: 'protective_close' }).allowed, true);
  assert.equal(checkFeatureEntitlement({ planId: 'PRO', subscriptionState: 'EXPIRED', feature: 'standard_bot_sim' }).allowed, false);
  assert.equal(checkFeatureEntitlement({ planId: 'PRIVATE', subscriptionState: 'ACTIVE', feature: 'live_trading' }).allowed, false);
  assert.equal(DEFAULT_MEMBERSHIP_PLANS.length, 4);

  // 6. Decimal-safe High-Water Mark Performance Fee Engine
  // Period 1: 1000 -> 1200 => profit 200 * 15% = 30
  const hwm1 = calculatePerformanceFee({ openingEquity: 1000, closingEquity: 1200, previousHwm: 1000, feeRatePct: 15, attributionSource: 'NEXO_BOT' });
  assert.equal(hwm1.eligibleProfit, 200);
  assert.equal(hwm1.fee, 30);
  assert.equal(hwm1.nextHwm, 1200);
  assert.equal(hwm1.simulatedOnly, true);

  // Period 2: drop to 1050 => 0 fee
  const hwm2 = calculatePerformanceFee({ openingEquity: 1200, closingEquity: 1050, previousHwm: 1200, feeRatePct: 15 });
  assert.equal(hwm2.fee, 0);

  // Period 3: deposit 500 during recovery (1050 -> 1600) => adjusted HWM 1700 => 0 fee!
  const hwm3 = calculatePerformanceFee({ openingEquity: 1050, closingEquity: 1600, deposits: 500, previousHwm: 1200, feeRatePct: 15 });
  assert.equal(hwm3.adjustedHwm, 1700);
  assert.equal(hwm3.fee, 0);

  // External manual trade must never incur NEXO performance fee
  const hwmExt = calculatePerformanceFee({ openingEquity: 1000, closingEquity: 1500, previousHwm: 1000, feeRatePct: 15, attributionSource: 'EXTERNAL_MANUAL' });
  assert.equal(hwmExt.fee, 0);

  // Duplicate crystallization rejected
  const hwmDup = calculatePerformanceFee({ openingEquity: 1000, closingEquity: 1500, alreadyCrystallizedPeriod: true });
  assert.equal(hwmDup.ok, false);
  assert.equal(hwmDup.fee, 0);

  // 7. Corporate Treasury, Allocation 100% Rule, Maker-Checker & AI Self-Approval Ban
  const treasury = createTreasurySnapshot();
  assert.equal(treasury.funds.length, TREASURY_FUND_IDS.length);
  assert.equal(treasury.segregatedFromCustomerFunds, true);

  const allocBadSum = proposeCapitalAllocation({ netVerifiedCashFlow: 1000, ratios: { proprietaryTradingPct: 50, corporateReservePct: 40, businessGrowthPct: 20 } });
  assert.equal(allocBadSum.ok, false);
  const allocAi = proposeCapitalAllocation({ netVerifiedCashFlow: 1000, isAiActor: true });
  assert.equal(allocAi.ok, false);
  const allocOk = proposeCapitalAllocation({ netVerifiedCashFlow: 1000, taxDue: 100, operatingDue: 200, refundReserveDue: 100, emergencyReserveBalance: 500, minEmergencyReserve: 300 });
  assert.equal(allocOk.ok, true);
  assert.equal(allocOk.status, 'PENDING_APPROVAL');
  assert.equal(allocOk.distributableCash, 600);
  assert.equal(allocOk.reinvestmentLockedByFlag, true);

  assert.equal(transitionAllocationStatus({ currentStatus: 'PENDING_APPROVAL', nextStatus: 'APPROVED', actorId: 'owner1', proposerId: 'owner1', actorRole: 'SUPER_ADMIN' }).ok, false, 'Maker-Checker must block same actor');
  assert.equal(transitionAllocationStatus({ currentStatus: 'PENDING_APPROVAL', nextStatus: 'APPROVED', actorId: 'ai', proposerId: 'owner1', isAiActor: true, actorRole: 'SUPER_ADMIN' }).ok, false, 'AI cannot approve capital transfers');
  assert.equal(transitionAllocationStatus({ currentStatus: 'PENDING_APPROVAL', nextStatus: 'APPROVED', actorId: 'checker2', proposerId: 'maker1', actorRole: 'SUPER_ADMIN' }).ok, true);

  // 8. Simulator & Secret-Scrubbed Audit Log
  const adv = simulateCapitalGrowth({ initialCapital: 1000, months: 6, scenario: 'ADVERSE' });
  assert.ok(adv.endingTradingCapital < 1000);
  assert.equal(adv.guaranteed, false);
  const aud = buildAuditEntry({ actor: 'owner', previousValue: { apiSecret: 'topsecret', limit: 10 }, newValue: { token: 'abc', limit: 20 } });
  assert.equal(aud.previousValue.apiSecret, '[REDACTED]');
  assert.equal(aud.newValue.token, '[REDACTED]');

  // 9. API Auth gating + V10.0 endpoints
  const storage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
  await storage.init();
  const tok = createSessionToken();
  await storage.createSession({ tokenHash: hashToken(tok), sessionId: 'sess_v10_test', deviceLabel: 'OwnerDesk', now });
  const botHandler = createBotHandler({ storage, botEngine: { runTick: async () => ({ ok: true }) }, now: () => now });

  const unauth = makeRes();
  await botHandler({ method: 'GET', url: '/api/bot?action=v10-overview', query: { action: 'v10-overview' }, headers: {} }, unauth);
  assert.equal(unauth.statusCode, 401);

  const authHeaders = { authorization: `Bearer ${tok}`, 'x-requested-with': 'NEXOTradeAI' };
  const rOv = makeRes();
  await botHandler({ method: 'GET', url: '/api/bot?action=v10-overview', query: { action: 'v10-overview' }, headers: authHeaders }, rOv);
  assert.equal(rOv.statusCode, 200);
  assert.equal(rOv.body.pillars.length, 8);
  assert.equal(rOv.body.safetyFlags.LIVE_TRADING_ENABLED, false);

  const rEmgNoConfirm = makeRes();
  await botHandler({
    method: 'POST',
    url: '/api/bot?action=v10-emergency-control',
    query: { action: 'v10-emergency-control' },
    headers: authHeaders,
    body: { control: 'pauseMemberNewEntries', enabled: true, confirm: false },
  }, rEmgNoConfirm);
  assert.equal(rEmgNoConfirm.statusCode, 400);

  const rEmgOk = makeRes();
  await botHandler({
    method: 'POST',
    url: '/api/bot?action=v10-emergency-control',
    query: { action: 'v10-emergency-control' },
    headers: authHeaders,
    body: { control: 'pauseMemberNewEntries', enabled: true, confirm: true, reason: 'Safety drill' },
  }, rEmgOk);
  assert.equal(rEmgOk.statusCode, 200);
  assert.equal(rEmgOk.body.autoClosedPositions, false);

  // 10. Static DB migration, CMS, Whitepaper & UI safety checks
  const sql = fs.readFileSync('neon/007_v10_enterprise_treasury_cms.sql', 'utf8');
  const sqlExec = sql.replace(/--.*$/gm, '');
  assert.ok(!/\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(sqlExec), 'Migration 007 must be strictly non-destructive');
  assert.ok(sql.includes('FORCE ROW LEVEL SECURITY'));
  assert.ok(sql.includes('trg_audit_immutable'));
  assert.ok(createDefaultCmsPages().every((p) => p.verifiedDataOnly));

  const ui = fs.readFileSync('public/v10-command-center.js', 'utf8');
  assert.ok(!/\.innerHTML\s*=|\.outerHTML\s*=|document\.write\(|\beval\(|new Function\(/.test(ui), 'v10-command-center.js must not use unsafe DOM/eval sinks');
  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.ok(html.includes('v10-command-center.js?v=10.0.0'));
  assert.ok(html.includes('data-nexo-auth="locked"'));

  console.log('V10.0 ENTERPRISE CAPITAL FLYWHEEL, SHIELD 360 & CMS TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
