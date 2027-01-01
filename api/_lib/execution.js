import {
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  QUOTE_FRESH_MS,
} from './constants.js';
import {
  createExchangeAdapter,
  reconcileExchangeState,
  resolveExecutionMode,
} from './bitgetAdapter.js';

export function createExecutionRouter({
  mode = resolveExecutionMode(),
  adapter = null,
  env = process.env,
  fetchFn = globalThis.fetch,
  nowFn = Date.now,
} = {}) {
  const effectiveMode = String(mode || 'paper').toLowerCase();
  const activeAdapter = adapter || createExchangeAdapter(effectiveMode, { env, fetchFn, nowFn });
  const seenClientOids = new Map();

  function rememberClientOid(oid, result, now) {
    if (!oid) return;
    seenClientOids.set(oid, { result, ts: now });
    if (seenClientOids.size > 500) {
      const oldest = seenClientOids.keys().next().value;
      if (oldest !== undefined) seenClientOids.delete(oldest);
    }
  }

  function validateQuoteFreshness(quoteTs, now) {
    if (quoteTs == null) return { ok: true };
    const age = Math.abs(now - Number(quoteTs));
    if (!Number.isFinite(age) || age > QUOTE_FRESH_MS) {
      return {
        ok: false,
        error: 'STALE_QUOTE_REJECTED',
        message: `Giá thị trường quá cũ (${Math.round((age || 0) / 1000)}s > ${Math.round(QUOTE_FRESH_MS / 1000)}s).`,
      };
    }
    return { ok: true };
  }

  return {
    mode: activeAdapter.mode,
    getStatus() {
      return {
        ...activeAdapter.getStatus(),
        resolvedMode: resolveExecutionMode(env),
        paperOnly: PAPER_ONLY,
        liveTradingEnabled: LIVE_TRADING_ENABLED,
      };
    },
    async executeEntry({ symbol, side, orderType = 'market', qty, price = null, stopLoss = null, takeProfit = null, clientOid, quoteTs = null, now = nowFn() }) {
      if (activeAdapter.mode === 'live' && (LIVE_TRADING_ENABLED !== true || PAPER_ONLY === true)) {
        const err = new Error('LIVE TRADING đang bị khóa cứng.');
        err.code = 'LIVE_TRADING_DISABLED';
        err.status = 403;
        throw err;
      }
      if (!clientOid) {
        return { ok: false, error: 'MISSING_CLIENT_OID', message: 'Bắt buộc có clientOid để chống lệnh trùng.' };
      }
      const existing = seenClientOids.get(clientOid);
      if (existing) {
        return { ...existing.result, idempotent: true };
      }
      const quoteCheck = validateQuoteFreshness(quoteTs, now);
      if (!quoteCheck.ok) return quoteCheck;

      try {
        const res = await activeAdapter.placeOrder({
          symbol,
          side,
          orderType,
          qty,
          price,
          stopLoss,
          takeProfit,
          reduceOnly: false,
          clientOid,
        });
        const normalized = { ...res, idempotent: false, executedAt: now };
        rememberClientOid(clientOid, normalized, now);
        return normalized;
      } catch (err) {
        return {
          ok: false,
          error: err?.code || 'EXCHANGE_ORDER_FAILED',
          message: err?.message || 'Không gửi được lệnh lên sàn.',
          status: err?.status || 502,
          safeRetry: err?.code === 'EXCHANGE_TIMEOUT' || err?.code === 'EXCHANGE_NETWORK_ERROR',
          clientOid,
        };
      }
    },
    async executeExit({ symbol, side, qty, orderType = 'market', price = null, clientOid, now = nowFn() }) {
      if (clientOid && seenClientOids.has(clientOid)) {
        return { ...seenClientOids.get(clientOid).result, idempotent: true };
      }
      try {
        const res = await activeAdapter.closePosition({
          symbol,
          side,
          qty,
          orderType,
          price,
          clientOid,
        });
        const normalized = { ...res, reduceOnly: true, idempotent: false, executedAt: now };
        rememberClientOid(clientOid, normalized, now);
        return normalized;
      } catch (err) {
        return {
          ok: false,
          error: err?.code || 'EXIT_FAILED',
          message: err?.message || 'Đóng vị thế thất bại — giữ nguyên trạng thái bảo vệ.',
          status: err?.status || 502,
          requiresRecovery: true,
          reduceOnly: true,
          clientOid,
        };
      }
    },
    async reconcile(workspaceState, symbol = null, now = nowFn()) {
      return reconcileExchangeState({
        adapter: activeAdapter,
        workspaceState,
        symbol,
        now,
      });
    },
  };
}
