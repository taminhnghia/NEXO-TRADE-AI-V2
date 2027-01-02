# NEXO TRADE AI V10.0+ — Business & Technology Whitepaper

**Tagline:** Simple Outside. Intelligent Inside.  
**Core Ecosystem Loop:** Research. Adapt. Trade. Protect. Earn. Reinvest. Scale.  
**Version:** 10.0.0  
**Safety Defaults:** `PAPER_ONLY=true` · `LIVE_TRADING_ENABLED=false` · `MEMBER_LIVE_TRADING_ENABLED=false` · `COMMERCIAL_ENABLED=false` · `PERFORMANCE_FEE_ENABLED=false` · `AUTO_CAPITAL_TRANSFER_ENABLED=false` · `CAPITAL_REINVESTMENT_ENABLED=false`

## 1. Executive Summary
NEXO TRADE AI V10.0+ consolidates all 144 modules into **8 Core Pillars**: NEXO Intelligence, NEXO Quant Lab, NEXO Autonomous Trader, NEXO Capital Guardian (Capital Shield 360°), NEXO Membership, NEXO Performance Economy, NEXO Smart Treasury & Capital Flywheel, and NEXO Command Center (Enterprise CMS).

> **Important Disclaimer:** Leveraged futures trading carries high risk of capital loss. No profits or minimum daily returns are guaranteed. The `5%+` daily net profit target is strictly an **aspirational research objective** with zero forced trades, zero Martingale, zero automatic leverage increases, and zero override of Capital Shield 360°.

## 2. Implemented Capabilities (Verified in Automated Tests)
- **Strictly 4 Serverless API Entry Files:** `api/auth.js`, `api/bot.js`, `api/db-health.js`, `api/sync.js`.
- **V8.0 Quantitative Engine (`public/nexo-v8-engine.js`):** 12-agent logical orchestrator, 24-strategy registry (zero Martingale), 8-state regime detector, walk-forward/sensitivity/deterministic block-bootstrap stress testing, Champion–Challenger promotion gates, drift detection, and deterministic read-only Copilot.
- **Capital Shield 360° (`api/_lib/capitalShield.js`):** Unified 7-layer trade approval wrapping the single V8 Capital Guardian engine, independent risk profiles (`CAPITAL_PRESERVATION`, `BALANCED`, `ACTIVE`, `CUSTOM`), automatic defensive modes (`NORMAL` → `CAUTION` → `DEFENSIVE` → `CAPITAL_LOCK` → `RESEARCH_ONLY`), Black Swan checks, daily 5%+ aspirational tracker (no hard cap, no forced trades), and capital scaling gates.
- **Founder Strategy Lab (`POST /api/bot?action=v10-founder-lab`):** Analyzes imported Bitget CSV/JSON trade histories strictly as research hypotheses (`HYPOTHESIS_REQUIRING_OOS_VALIDATION`), clearly separating Account ROI from Margin ROE and including losses and fees.
- **Commercial Core, Treasury & CMS (`api/_lib/enterpriseCore.js`):** Least-privilege RBAC (no admin role can read member API secrets or trade on behalf of members), tenant isolation checks, config-driven Membership Plans (`FREE`, `PRO`, `AI_ELITE`, `PRIVATE`), decimal-safe cash-flow-adjusted High-Water Mark performance fee engine with strict trade attribution, segregated 8-fund Corporate Treasury, Maker–Checker capital allocation workflow (`100%` sum rule, AI self-approval denied), deterministic Capital Growth simulator (`ADVERSE` / `BASE` / `FAVORABLE`), dynamic CMS block schema, 8 independent corporate emergency controls, and secret-scrubbed append-only audit log entries.
- **Non-Destructive Database Migration (`neon/007_v10_enterprise_treasury_cms.sql`):** Purely additive schema extending `001`–`006` with tenants, billing ledger, HWM periods, corporate treasury funds, capital allocations, CMS pages/versions, and immutable audit triggers with forced RLS.
- **UI Safety (`public/v8-os.js`, `public/v10-command-center.js`):** Zero `.innerHTML` / `eval`, auth-locked behind `body[data-nexo-auth="locked"]`, responsive mobile/desktop.

## 3. Infrastructure Limits & Locked Future Stages
- **Vercel Serverless Execution:** Browser-independent BOT ticks rely on external cron invocations to `/api/bot?action=tick` (`CRON_SECRET`), not an always-on 24/7 worker daemon.
- **Locked Commercial & Financial Functions:** Live real-money trading, member live trading, public registration, live PayOS/payment billing, live performance fee collection, automated bank/exchange capital transfers, and auto-scaling remain **server-locked (`false`)** until formal legal, security, reconciliation, and out-of-sample performance gates are signed off.

## 4. Preserved Legacy Strategy Reference — TIM Trading Strategy
NEXO TRADE AI V10.0+ retains the verified baseline modules (`public/indicators.js`, `public/protection.js`, `public/portfolio.js`, `public/margin-mode.js`) implementing the original **TIM Trading Strategy** rules alongside the new V8.0/V10.0 architecture:
- Closed-candle confirmation with strict freshness checks before any automated signal evaluation.
- Hard capital protection lock, consecutive loss-streak protection, and 48-hour re-authentication enforcement for new risk actions.
- Isolated and Cross collateral calculations preserved without altering historical balances, positions, or journal records.
