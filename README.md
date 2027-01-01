# NEXO Trade AI V6.0 Turbo

Autonomous paper-trading terminal using public Bitget market data, Neon PostgreSQL Cloud persistence, and a hardened server-side exchange adapter layer (`paper` and `bitget-demo` only; `LIVE_TRADING_ENABLED = false`, `PAPER_ONLY = true`).

## Architecture
- **Frontend (`public/`)**: Zero-build HTML/CSS/JS terminal featuring one-screen chart-first desktop/mobile layout, unified collision-avoiding candle/crosshair info panel (desktop hover & mobile long-press), trading countdown, order flow drawer, interactive SL/TP drag, partial/limit/batch reduce-only position closing, auth gate, prominent Emergency Stop button, Strategy Lab (6 strategies), VI/EN toggle, Dark/Light theme, and notifications with 24h daily report.
- **Serverless API (`api/`, strictly 4 Vercel functions)**:
  - `api/auth.js`: login/setup/logout/revoke with rate limiting, failed-login audit logs, strict 48h re-authentication window, and secure `HttpOnly` cookies.
  - `api/bot.js`: ONE BOT – ONE SESSION distributed lock, fencing token, `tick`, `emergency-stop`, read-only Bitget `orderflow`, safe `exchange-status`, and `reconcile`.
  - `api/sync.js`: optimistic-concurrency workspace sync, `adjust-protection`, hardened reduce-only `partial-close`/`limit-close`/`batch-close`, `place-chart-order`, `guardian-settings`, and `daily-report`.
  - `api/db-health.js`: Neon health & migration status check.
- **Shared server libraries (`api/_lib/`)**: `constants.js`, `auth.js`, `storage.js`, `market.js`, `botEngine.js`, `rateLimit.js`, `bitgetAdapter.js`, `execution.js`, `dailyReport.js`, `http.js`, `runtime.js`.
- **Single runtime dependency**: `@neondatabase/serverless`.

## Hard Safety Invariants
- `PAPER_ONLY = true` and `LIVE_TRADING_ENABLED = false` are hard-locked.
- No API keys or secrets ever leave the server or enter `public/`.
- Bitget Demo adapter always sends `paptrading: 1` and blocks withdrawal/transfer endpoints.
- Smart Hedging defaults strictly to `OFF`.
- New positions and BOT start/resume/takeover are blocked without valid `< 48h` authentication; protective exits and Emergency Stop remain allowed for authenticated sessions.

## One-Time Setup Checklist
1. **Environment variables** (copy `.env.example` into Vercel Project Settings):
   - `DATABASE_URL`: Neon PostgreSQL connection string.
   - `ADMIN_PASSCODE`: Server-side owner passcode.
   - `CRON_SECRET`: Random bearer token for external scheduler.
   - `EXECUTION_MODE`: `paper` (default) or `bitget-demo`.
   - `LIVE_TRADING_ENABLED`: keep `false`.
   - Optional for Bitget Demo only (no withdrawal permissions!): `BITGET_DEMO_API_KEY`, `BITGET_DEMO_API_SECRET`, `BITGET_DEMO_PASSPHRASE`.
2. **Database migrations**: apply Neon SQL migrations `001 → 002 → 003` (additive, non-destructive).
3. **External scheduler**: point a free cron trigger (e.g., cron-job.org / GitHub Actions schedule) at `POST https://<domain>/api/bot?action=tick` with header `Authorization: Bearer $CRON_SECRET`.
4. **Verify**: open `/api/db-health` and `/api/bot?action=exchange-status`, sign in, and confirm `liveTradingEnabled: false`.

## Verification & Testing
```bash
npm ci
npm run lint
npm run build
npm test
npm run backtest:v593   # Optional: fetches live public Bitget candles
```

## Rollback
To roll back safely, redeploy the previous verified Vercel deployment (baseline `d43ab14` / `42e32d7`). All migrations (`001 → 002 → 003`) are additive and backward-compatible; no database reset is required.
