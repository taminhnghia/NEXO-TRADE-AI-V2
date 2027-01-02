# NEXO TRADE AI V8.0 — Whitepaper

**Tagline:** Simple Outside. Intelligent Inside.  
**Core Loop:** Research. Adapt. Trade. Protect. Improve.  
**Version:** 8.0.0  
**Safety Default:** `PAPER_ONLY = true`, `LIVE_TRADING_ENABLED = false`

## 1. Executive Summary
NEXO TRADE AI V8.0 is a quantitative futures trading operating system built for capital preservation, execution reliability, and explainable decision-making. It strictly separates **Paper Trading**, **Bitget Demo**, and **Live Trading (permanently disabled in V8.0)** while preserving full audit history in Neon PostgreSQL.

> **Disclaimer:** Trading leveraged futures carries high risk of capital loss. NEXO TRADE AI does not guarantee profits, does not use Martingale sizing, and labels internal signal scores (`0–100`) explicitly as heuristic scores — **never** as calibrated win probabilities.

## 2. Implemented Architecture (V8.0)
- **Strictly 4 Serverless API Entry Files:** `api/auth.js`, `api/bot.js`, `api/db-health.js`, `api/sync.js`.
- **Database Integrity & Migrations:** Consolidated idempotent Neon PostgreSQL migrations (`neon/005_v621_consolidated_idempotent.sql` and `neon/006_mode_profiles.sql`) with read-only schema readiness checks (`DB_SCHEMA_MISSING`) and trigger-guarded Paper / Bitget Demo profile isolation.
- **Bitget Connectivity Hardening:** Enhanced `checkFlatAccount()` performs per-step `Promise.allSettled` checks across V2 Mix and V3 UTA endpoints, flags malformed responses and incomplete pagination cursors (`endId`, `idLessThan`, `cursor`, `nextCursor`, `nextPageCursor`), and remains strictly fail-closed.
- **12-Agent Logical Orchestrator (`public/nexo-v8-engine.js`):** Deterministic execution across Market Scout, Market Analyst, Regime Detector, Strategy Researcher, Strategy Validator, Strategy Router, Capital Guardian, Execution Trader, Position Manager, Portfolio Optimizer, Performance Coach, and System Supervisor.
- **24-Strategy Quantitative Registry:** 6 core V6+ strategies plus 18 V8.0 research-tagged strategies across trend, breakout, mean reversion, volatility, momentum, structure, multi-timeframe, and defensive cash preservation. **Zero Martingale.**
- **8-State Market Regime Detector:** `BULL_TREND`, `BEAR_TREND`, `SIDEWAYS`, `BREAKOUT`, `COMPRESSION`, `HIGH_VOLATILITY`, `LOW_LIQUIDITY`, `UNCERTAIN`.
- **Validation & Governance:** Walk-forward rolling splits, parameter sensitivity, deterministic seeded block-bootstrap Monte Carlo stress tests, Champion–Challenger promotion gates, and strategy drift detection (`NONE`, `WATCH`, `ALERT`, `CRITICAL`).
- **Independent Capital Guardian:** Server-side veto layer verifying capital lock, loss streaks, leverage, gross exposure, margin utilization, quote freshness, spread, and net R:R. Cannot be overridden by AI Copilot or Strategy Router.
- **Two-Step Safe Reverse Position (`POST /api/sync?action=reverse-position`):** Requires explicit `confirm: true` and `<48h` authentication. Closes Reduce-Only first, confirms flat state, re-checks Capital Guardian, and only then opens the opposite position.
- **Quantitative AI Copilot (`POST /api/bot?action=v8-copilot`):** Deterministic, read-only VI/EN assistant with zero paid API dependency and zero order-placement authority.
- **Zero-`.innerHTML` V8.0 OS UI (`public/v8-os.js`):** Simple / Pro / AI Autopilot display modes sharing the exact same account, Neon state, and risk rules.

## 3. Infrastructure Limitations (Honest Disclosure)
- **Vercel Serverless Runtime:** Browser-independent BOT ticks rely on external cron requests to `/api/bot?action=tick` secured with `CRON_SECRET`. It is **not** an always-on 24/7 daemon inside a single serverless function.
- **Bitget Demo & Live Neon:** Verified automatically via mocked end-to-end tests in CI. Live Neon migration status, live Bitget Demo connectivity, and fresh production login must always be confirmed directly against the deployed environment.

## 4. Future Roadmap (Not Yet Implemented)
- Optional dedicated 24/7 worker process for sub-second streaming execution outside Vercel Cron limits.
- Exchange-native OCO / trailing order synchronization after extended live-demo observation.
- Externally audited probability calibration once large live-paper sample sizes are accumulated.
- Live real-money trading (strictly disabled until formal multi-stage sign-off).

## 5. Preserved Legacy Strategy Reference — TIM Trading Strategy
NEXO TRADE AI V8.0 retains the verified baseline modules (`public/indicators.js`, `public/protection.js`, `public/portfolio.js`, `public/margin-mode.js`) implementing the original **TIM Trading Strategy** rules alongside the new V8.0 quantitative registry:
- Closed-candle confirmation with strict freshness checks before any automated signal evaluation.
- Hard capital protection lock, consecutive loss-streak protection, and 48-hour re-authentication enforcement for new risk actions.
- Isolated and Cross collateral calculations preserved without altering historical balances, positions, or journal records.
