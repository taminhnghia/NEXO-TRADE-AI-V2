import {
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  QUOTE_FRESH_MS,
} from './constants.js';
import {
  computeMinDemoOrderQty,
  createExchangeAdapter,
  normalizeBitgetClientOid,
  reconcileExchangeState,
  resolveExecutionMode,
  validateDemoOrderSpec,
} from './bitgetAdapter.js';

const AMBIGUOUS_ERROR_CODES = new Set([
  'EXCHANGE_TIMEOUT',
  'EXCHANGE_NETWORK_ERROR',
  'HTTP_500',
  'HTTP_502',
  'HTTP_503',
  'HTTP_504',
  '40015', // Bitget system busy / ambiguous state
]);

const NON_AMBIGUOUS_CONFIG_CODES = new Set([
  'BITGET_DEMO_NOT_CONFIGURED',
  'EXCHANGE_NOT_CONFIGURED',
  'FETCH_UNAVAILABLE',
  'LIVE_TRADING_DISABLED',
  'WITHDRAWAL_FORBIDDEN',
  'INVALID_SYMBOL',
  'INVALID_QTY',
  'INVALID_PRICE',
  'INVALID_ORDER_ID',
]);

function isAmbiguousExchangeError(err) {
  const code = String(err?.code || '').toUpperCase();
  if (NON_AMBIGUOUS_CONFIG_CODES.has(code)) return false;
  if (AMBIGUOUS_ERROR_CODES.has(code)) return true;
  const status = Number(err?.status || 0);
  return status === 408 || status === 504 || status === 503 || status === 502 || status === 500;
}

function safeOrderSummary(res, fallback = {}) {
  return {
    ok: Boolean(res?.ok),
    mode: res?.mode || fallback.mode || 'paper',
    orderId: res?.orderId || fallback.orderId || null,
    clientOid: res?.clientOid || fallback.clientOid || null,
    symbol: res?.symbol || fallback.symbol || null,
    side: res?.side || fallback.side || null,
    orderType: res?.orderType || fallback.orderType || 'market',
    qty: Number.isFinite(Number(res?.qty)) ? Number(res.qty) : (Number(fallback.qty) || 0),
    filledQty: Number.isFinite(Number(res?.filledQty)) ? Number(res.filledQty) : 0,
    avgPrice: Number.isFinite(Number(res?.avgPrice)) && Number(res.avgPrice) > 0
      ? Number(res.avgPrice)
      : (Number.isFinite(Number(res?.price)) && Number(res.price) > 0 ? Number(res.price) : null),
    fee: Number.isFinite(Number(res?.fee)) ? Number(res.fee) : 0,
    reduceOnly: Boolean(res?.reduceOnly ?? fallback.reduceOnly),
    status: res?.status || fallback.status || 'FILLED',
  };
}

function normalizeExitSide(side) {
  return side === 1 || String(side).toLowerCase() === 'long' ? 'sell' : 'buy';
}

function normalizeEntrySide(side) {
  return side === 1 || String(side).toLowerCase() === 'buy' ? 'buy' : 'sell';
}

export function createExecutionRouter({
  mode = resolveExecutionMode(),
  adapter = null,
  storage = null,
  env = process.env,
  fetchFn = globalThis.fetch,
  nowFn = Date.now,
} = {}) {
  const effectiveMode = String(mode || 'paper').toLowerCase();
  const activeAdapter = adapter || createExchangeAdapter(effectiveMode, { env, fetchFn, nowFn });
  const hasDurableLedger = Boolean(
    storage &&
      typeof storage.reserveExecutionOrder === 'function' &&
      typeof storage.updateExecutionOrder === 'function'
  );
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

  async function recoverSingleOrder(order, now = nowFn()) {
    if (!order || !order.clientOid) return { recovered: false, status: 'UNKNOWN', order: null };
    if (activeAdapter.mode === 'paper' || typeof activeAdapter.getOrderDetail !== 'function') {
      return { recovered: false, status: order.status, order };
    }
    try {
      const detail = await activeAdapter.getOrderDetail({
        symbol: order.symbol,
        orderId: order.exchangeOrderId || null,
        clientOid: order.clientOid,
      });
      const nextStatus = ['FILLED', 'PARTIAL', 'OPEN', 'CANCELLED'].includes(detail?.status)
        ? detail.status
        : 'UNKNOWN';
      const summary = safeOrderSummary(
        {
          ok: nextStatus !== 'CANCELLED' && nextStatus !== 'UNKNOWN',
          mode: activeAdapter.mode,
          orderId: detail?.orderId || order.exchangeOrderId || null,
          clientOid: detail?.clientOid || order.clientOid,
          symbol: order.symbol,
          side: order.side,
          orderType: order.orderType,
          qty: detail?.orderedQty || order.qty,
          filledQty: detail?.filledQty || 0,
          avgPrice: detail?.avgPrice || order.price || null,
          fee: detail?.fee || 0,
          reduceOnly: order.reduceOnly,
          status: nextStatus,
        },
        { mode: activeAdapter.mode, clientOid: order.clientOid, symbol: order.symbol, side: order.side, reduceOnly: order.reduceOnly }
      );
      const updated = hasDurableLedger
        ? await storage.updateExecutionOrder(order.clientOid, {
            status: nextStatus,
            exchangeOrderId: summary.orderId,
            filledQty: summary.filledQty,
            avgPrice: summary.avgPrice,
            fee: summary.fee,
            responseJson: summary,
            errorCode: null,
            errorMessage: null,
            incrementRecoveryAttempts: true,
            updatedAt: now,
          })
        : { ...order, ...summary, status: nextStatus, recoveryAttempts: (order.recoveryAttempts || 0) + 1, updatedAt: now };

      return {
        recovered: nextStatus === 'FILLED' || nextStatus === 'PARTIAL' || nextStatus === 'OPEN' || nextStatus === 'CANCELLED',
        status: nextStatus,
        order: updated,
        summary,
      };
    } catch (err) {
      if (hasDurableLedger) {
        const updated = await storage.updateExecutionOrder(order.clientOid, {
          status: 'UNKNOWN',
          errorCode: err?.code || 'RECOVERY_LOOKUP_FAILED',
          errorMessage: err?.message || 'Chưa xác minh được trạng thái lệnh trên sàn.',
          incrementRecoveryAttempts: true,
          updatedAt: now,
        });
        return { recovered: false, status: 'UNKNOWN', order: updated, error: err };
      }
      return { recovered: false, status: 'UNKNOWN', order, error: err };
    }
  }

  async function handleDuplicateOrder(existing, clientOid, now) {
    if (!existing) {
      return {
        ok: false,
        idempotent: true,
        unknownOrder: true,
        requiresRecovery: true,
        safeRetry: false,
        error: 'ORDER_UNKNOWN_RECOVERY_REQUIRED',
        message: 'Lệnh trùng đang ở trạng thái chưa rõ — chặn gửi lại.',
        status: 504,
        clientOid,
      };
    }
    if (['FILLED', 'PARTIAL', 'OPEN'].includes(existing.status)) {
      const saved = existing.responseJson && typeof existing.responseJson === 'object' ? existing.responseJson : {};
      return {
        ...saved,
        ok: true,
        mode: existing.executionMode,
        orderId: existing.exchangeOrderId || saved.orderId || null,
        clientOid,
        status: existing.status,
        filledQty: existing.filledQty,
        avgPrice: existing.avgPrice,
        fee: existing.fee,
        reduceOnly: existing.reduceOnly,
        idempotent: true,
        reusedFromStore: true,
        executedAt: existing.updatedAt || now,
      };
    }
    if (existing.status === 'REJECTED' || existing.status === 'CANCELLED') {
      return {
        ok: false,
        idempotent: true,
        reusedFromStore: true,
        unknownOrder: false,
        error: existing.errorCode || 'ORDER_PREVIOUSLY_REJECTED',
        message: existing.errorMessage || 'Lệnh cùng clientOid trước đó đã bị từ chối hoặc hủy.',
        status: 409,
        clientOid,
      };
    }
    // PENDING / SUBMITTED / UNKNOWN: perform read-only lookup instead of blind duplicate placement.
    const rec = await recoverSingleOrder(existing, now);
    if (rec.recovered && ['FILLED', 'PARTIAL', 'OPEN'].includes(rec.status)) {
      return {
        ...(rec.summary || {}),
        ok: true,
        idempotent: true,
        recovered: true,
        reusedFromStore: true,
        executedAt: now,
      };
    }
    if (rec.status === 'CANCELLED') {
      return {
        ok: false,
        idempotent: true,
        recovered: true,
        unknownOrder: false,
        error: 'ORDER_CANCELLED',
        message: 'Lệnh trước đó đã bị hủy trên sàn.',
        status: 409,
        clientOid,
      };
    }
    return {
      ok: false,
      idempotent: true,
      unknownOrder: true,
      requiresRecovery: true,
      safeRetry: false,
      error: 'ORDER_UNKNOWN_RECOVERY_REQUIRED',
      message: 'Lệnh trước đó chưa xác định kết quả trên sàn — chặn gửi trùng, cần reconcile.',
      status: 504,
      clientOid,
      order: rec.order || existing,
    };
  }

  async function finalizeUnknownAfterError({ err, clientOid, symbol, side, orderType, qty, reduceOnly, now }) {
    const errCode = err?.code || 'EXCHANGE_TIMEOUT';
    const errMsg = err?.message || 'Kết quả gửi lệnh không xác định.';
    if (hasDurableLedger) {
      await storage.updateExecutionOrder(clientOid, {
        status: 'UNKNOWN',
        errorCode: errCode,
        errorMessage: errMsg,
        updatedAt: now,
      });
    }
    // Single read-only confirmation lookup to resolve timeout/network drop immediately if exchange accepted it.
    if (activeAdapter.mode !== 'paper' && typeof activeAdapter.getOrderDetail === 'function') {
      const rec = await recoverSingleOrder(
        { clientOid, symbol, side, orderType, qty, reduceOnly, status: 'UNKNOWN', exchangeOrderId: null, recoveryAttempts: 0 },
        now
      );
      if (rec.recovered && ['FILLED', 'PARTIAL', 'OPEN'].includes(rec.status)) {
        return {
          ...(rec.summary || {}),
          ok: true,
          recovered: true,
          idempotent: false,
          executedAt: now,
        };
      }
      if (rec.recovered && rec.status === 'CANCELLED') {
        return {
          ok: false,
          recovered: true,
          unknownOrder: false,
          requiresRecovery: false,
          safeRetry: false,
          error: 'ORDER_CANCELLED',
          message: 'Lệnh đã bị hủy trên sàn.',
          status: 409,
          clientOid,
        };
      }
    }
    return {
      ok: false,
      unknownOrder: true,
      requiresRecovery: true,
      safeRetry: false,
      error: errCode,
      message: `${errMsg} (đã ghi nhận UNKNOWN để đối soát — không tự gửi lại).`,
      status: err?.status || 504,
      reduceOnly: Boolean(reduceOnly),
      clientOid,
    };
  }

  return {
    mode: activeAdapter.mode,
    hasDurableLedger,
    getStatus() {
      return {
        ...activeAdapter.getStatus(),
        resolvedMode: resolveExecutionMode(env),
        durableLedger: hasDurableLedger,
        paperOnly: PAPER_ONLY,
        liveTradingEnabled: LIVE_TRADING_ENABLED,
      };
    },
    async executeEntry({
      symbol,
      side,
      orderType = 'market',
      qty,
      price = null,
      stopLoss = null,
      takeProfit = null,
      clientOid,
      quoteTs = null,
      source = 'Thủ công',
      marginMode = 'isolated',
      now = nowFn(),
    }) {
      if (activeAdapter.mode === 'live' && (LIVE_TRADING_ENABLED !== true || PAPER_ONLY === true)) {
        const err = new Error('LIVE TRADING đang bị khóa cứng.');
        err.code = 'LIVE_TRADING_DISABLED';
        err.status = 403;
        throw err;
      }
      if (!clientOid) {
        return { ok: false, error: 'MISSING_CLIENT_OID', message: 'Bắt buộc có clientOid để chống lệnh trùng.' };
      }
      const cid = String(clientOid).trim().slice(0, 64);

      if (hasDurableLedger) {
        const existing = await storage.getExecutionOrder(cid);
        if (existing) {
          return handleDuplicateOrder(existing, cid, now);
        }
      } else {
        const existing = seenClientOids.get(cid);
        if (existing) {
          return { ...existing.result, idempotent: true };
        }
      }

      const quoteCheck = validateQuoteFreshness(quoteTs, now);
      if (!quoteCheck.ok) return quoteCheck;

      const normalizedSide = normalizeEntrySide(side);
      const normalizedType = String(orderType || 'market').toLowerCase() === 'limit' ? 'limit' : 'market';

      if (hasDurableLedger) {
        const reserved = await storage.reserveExecutionOrder({
          clientOid: cid,
          executionMode: activeAdapter.mode === 'bitget-demo' ? 'bitget-demo' : 'paper',
          source,
          action: 'ENTRY',
          symbol,
          side: normalizedSide,
          orderType: normalizedType,
          qty,
          price,
          reduceOnly: false,
          now,
        });
        if (!reserved.ok) {
          if (reserved.duplicate) {
            return handleDuplicateOrder(reserved.order, cid, now);
          }
          return {
            ok: false,
            error: reserved.error || 'RESERVE_ORDER_FAILED',
            message: reserved.message || 'Không tạo được bản ghi idempotency cho lệnh.',
            status: 400,
            clientOid: cid,
          };
        }
      }

      try {
        const res = await activeAdapter.placeOrder({
          symbol,
          side,
          orderType: normalizedType,
          qty,
          price,
          stopLoss,
          takeProfit,
          marginMode,
          reduceOnly: false,
          clientOid: cid,
        });
        const finalStatus = res?.status || (normalizedType === 'limit' ? 'OPEN' : 'FILLED');
        const summary = safeOrderSummary(
          { ...res, status: finalStatus },
          { mode: activeAdapter.mode, clientOid: cid, symbol, side: normalizedSide, orderType: normalizedType, qty, reduceOnly: false, status: finalStatus }
        );
        if (hasDurableLedger) {
          await storage.updateExecutionOrder(cid, {
            status: finalStatus,
            exchangeOrderId: summary.orderId,
            filledQty: finalStatus === 'FILLED' ? (summary.filledQty || Number(qty)) : summary.filledQty,
            avgPrice: summary.avgPrice ?? (price != null ? Number(price) : null),
            fee: summary.fee,
            responseJson: summary,
            updatedAt: now,
          });
        }
        const normalized = { ...res, ...summary, idempotent: false, executedAt: now };
        rememberClientOid(cid, normalized, now);
        return normalized;
      } catch (err) {
        if (isAmbiguousExchangeError(err)) {
          return finalizeUnknownAfterError({
            err,
            clientOid: cid,
            symbol,
            side: normalizedSide,
            orderType: normalizedType,
            qty,
            reduceOnly: false,
            now,
          });
        }
        if (hasDurableLedger) {
          await storage.updateExecutionOrder(cid, {
            status: 'REJECTED',
            errorCode: err?.code || 'EXCHANGE_ORDER_FAILED',
            errorMessage: err?.message || 'Không gửi được lệnh lên sàn.',
            updatedAt: now,
          });
        }
        return {
          ok: false,
          unknownOrder: false,
          requiresRecovery: false,
          error: err?.code || 'EXCHANGE_ORDER_FAILED',
          message: err?.message || 'Không gửi được lệnh lên sàn.',
          status: err?.status || 502,
          safeRetry: false,
          clientOid: cid,
        };
      }
    },
    async executeExit({
      symbol,
      side,
      qty,
      orderType = 'market',
      price = null,
      clientOid,
      source = 'Thủ công',
      now = nowFn(),
    }) {
      if (activeAdapter.mode === 'live' && (LIVE_TRADING_ENABLED !== true || PAPER_ONLY === true)) {
        const err = new Error('LIVE TRADING đang bị khóa cứng.');
        err.code = 'LIVE_TRADING_DISABLED';
        err.status = 403;
        throw err;
      }
      const cid = clientOid ? String(clientOid).trim().slice(0, 64) : '';
      if (cid) {
        if (hasDurableLedger) {
          const existing = await storage.getExecutionOrder(cid);
          if (existing) {
            return handleDuplicateOrder(existing, cid, now);
          }
        } else if (seenClientOids.has(cid)) {
          return { ...seenClientOids.get(cid).result, idempotent: true };
        }
      }

      const exitSide = normalizeExitSide(side);
      const normalizedType = String(orderType || 'market').toLowerCase() === 'limit' ? 'limit' : 'market';

      if (hasDurableLedger && cid) {
        const reserved = await storage.reserveExecutionOrder({
          clientOid: cid,
          executionMode: activeAdapter.mode === 'bitget-demo' ? 'bitget-demo' : 'paper',
          source,
          action: normalizedType === 'limit' ? 'LIMIT_EXIT' : 'EXIT',
          symbol,
          side: exitSide,
          orderType: normalizedType,
          qty,
          price,
          reduceOnly: true,
          now,
        });
        if (!reserved.ok) {
          if (reserved.duplicate) {
            return handleDuplicateOrder(reserved.order, cid, now);
          }
          return {
            ok: false,
            error: reserved.error || 'RESERVE_ORDER_FAILED',
            message: reserved.message || 'Không tạo được bản ghi idempotency cho lệnh đóng.',
            status: 400,
            reduceOnly: true,
            clientOid: cid,
          };
        }
      }

      try {
        const res = await activeAdapter.closePosition({
          symbol,
          side,
          qty,
          orderType: normalizedType,
          price,
          clientOid: cid || undefined,
        });
        const finalStatus = res?.status || (normalizedType === 'limit' ? 'OPEN' : 'FILLED');
        const summary = safeOrderSummary(
          { ...res, status: finalStatus, reduceOnly: true },
          { mode: activeAdapter.mode, clientOid: cid || res?.clientOid, symbol, side: exitSide, orderType: normalizedType, qty, reduceOnly: true, status: finalStatus }
        );
        if (hasDurableLedger && cid) {
          await storage.updateExecutionOrder(cid, {
            status: finalStatus,
            exchangeOrderId: summary.orderId,
            filledQty: finalStatus === 'FILLED' ? (summary.filledQty || Number(qty)) : summary.filledQty,
            avgPrice: summary.avgPrice ?? (price != null ? Number(price) : null),
            fee: summary.fee,
            responseJson: summary,
            updatedAt: now,
          });
        }
        const normalized = { ...res, ...summary, reduceOnly: true, idempotent: false, executedAt: now };
        if (cid) rememberClientOid(cid, normalized, now);
        return normalized;
      } catch (err) {
        if (isAmbiguousExchangeError(err) && cid) {
          return finalizeUnknownAfterError({
            err,
            clientOid: cid,
            symbol,
            side: exitSide,
            orderType: normalizedType,
            qty,
            reduceOnly: true,
            now,
          });
        }
        if (hasDurableLedger && cid) {
          await storage.updateExecutionOrder(cid, {
            status: isAmbiguousExchangeError(err) ? 'UNKNOWN' : 'REJECTED',
            errorCode: err?.code || 'EXIT_FAILED',
            errorMessage: err?.message || 'Đóng vị thế thất bại.',
            updatedAt: now,
          });
        }
        return {
          ok: false,
          unknownOrder: isAmbiguousExchangeError(err),
          error: err?.code || 'EXIT_FAILED',
          message: err?.message || 'Đóng vị thế thất bại — giữ nguyên trạng thái bảo vệ.',
          status: err?.status || 502,
          requiresRecovery: true,
          reduceOnly: true,
          clientOid: cid || null,
        };
      }
    },
    async cancelOrder({ symbol, orderId = null, clientOid = null, now = nowFn() }) {
      if (activeAdapter.mode === 'live' && (LIVE_TRADING_ENABLED !== true || PAPER_ONLY === true)) {
        const err = new Error('LIVE TRADING đang bị khóa cứng.');
        err.code = 'LIVE_TRADING_DISABLED';
        err.status = 403;
        throw err;
      }
      try {
        const res = await activeAdapter.cancelOrder({ symbol, orderId, clientOid });
        if (hasDurableLedger && clientOid) {
          await storage.updateExecutionOrder(clientOid, {
            status: 'CANCELLED',
            exchangeOrderId: res?.orderId || orderId || undefined,
            updatedAt: now,
          });
        }
        return { ok: true, mode: activeAdapter.mode, orderId: res?.orderId || orderId, clientOid: res?.clientOid || clientOid };
      } catch (err) {
        return {
          ok: false,
          error: err?.code || 'CANCEL_FAILED',
          message: err?.message || 'Không hủy được lệnh trên sàn.',
          status: err?.status || 502,
          orderId,
          clientOid,
        };
      }
    },
    async recoverUnknownOrders({ symbol = null, limit = 20, now = nowFn() } = {}) {
      if (!hasDurableLedger || typeof storage.listUnknownOrders !== 'function') {
        return { checked: 0, recovered: 0, stillUnknown: 0, cancelled: 0, items: [] };
      }
      const pending = await storage.listUnknownOrders({
        mode: activeAdapter.mode === 'bitget-demo' ? 'bitget-demo' : null,
        limit,
      });
      const filtered = symbol
        ? pending.filter((o) => String(o.symbol).toUpperCase() === String(symbol).toUpperCase())
        : pending;
      let recovered = 0;
      let stillUnknown = 0;
      let cancelled = 0;
      const items = [];
      for (const order of filtered) {
        const res = await recoverSingleOrder(order, now);
        if (res.recovered) {
          if (res.status === 'CANCELLED') cancelled += 1;
          else recovered += 1;
        } else {
          stillUnknown += 1;
        }
        items.push({
          clientOid: order.clientOid,
          symbol: order.symbol,
          action: order.action,
          previousStatus: order.status,
          status: res.status,
          recovered: res.recovered,
          exchangeOrderId: res.order?.exchangeOrderId || order.exchangeOrderId || null,
          filledQty: res.order?.filledQty ?? order.filledQty ?? 0,
        });
      }
      return { checked: filtered.length, recovered, stillUnknown, cancelled, items };
    },
    async getDiagnostics({ symbol = 'ZECUSDT', now = nowFn() } = {}) {
      if (typeof activeAdapter.runDiagnostics !== 'function') {
        return {
          ok: false,
          connected: false,
          mode: activeAdapter.mode,
          error: 'DIAGNOSTICS_UNAVAILABLE',
          messageVi: 'Adapter hiện tại chưa hỗ trợ chẩn đoán kết nối.',
          messageEn: 'Current adapter does not support connectivity diagnostics.',
          checkedAt: now,
        };
      }
      return activeAdapter.runDiagnostics({ symbol, now });
    },
    async runMinSizeDemoTest({
      symbol = 'ZECUSDT',
      side = 'buy',
      leverage = 5,
      marginMode = 'isolated',
      stopLoss = null,
      takeProfit = null,
      refPrice = null,
      confirm = false,
      confirmText = '',
      clientOid = null,
      workspaceState = null,
      now = nowFn(),
    } = {}) {
      if (activeAdapter.mode === 'live' && (LIVE_TRADING_ENABLED !== true || PAPER_ONLY === true)) {
        const err = new Error('LIVE TRADING đang bị khóa cứng (LIVE_TRADING_ENABLED=false).');
        err.code = 'LIVE_TRADING_DISABLED';
        err.status = 403;
        throw err;
      }
      if (activeAdapter.mode !== 'bitget-demo') {
        return {
          ok: false,
          status: 400,
          error: 'DEMO_ADAPTER_REQUIRED',
          messageVi: 'Thử nghiệm lệnh Demo chỉ khả dụng khi EXECUTION_MODE=bitget-demo.',
          messageEn: 'Minimum-size Demo order test is only available when EXECUTION_MODE=bitget-demo.',
        };
      }
      if (confirm !== true || String(confirmText || '').trim() !== 'DEMO_TEST_ORDER') {
        return {
          ok: false,
          status: 400,
          error: 'EXPLICIT_CONFIRMATION_REQUIRED',
          messageVi: 'Bắt buộc xác nhận rõ ràng (confirm=true và confirmText="DEMO_TEST_ORDER").',
          messageEn: 'Explicit confirmation required (confirm=true and confirmText="DEMO_TEST_ORDER").',
        };
      }
      if (hasDurableLedger && typeof storage.listUnknownOrders === 'function') {
        const unresolved = await storage.listUnknownOrders({ mode: 'bitget-demo', limit: 10 });
        if (unresolved.length > 0) {
          return {
            ok: false,
            status: 409,
            error: 'ORDER_UNKNOWN_RECOVERY_REQUIRED',
            messageVi: `Đang có ${unresolved.length} lệnh UNKNOWN — chặn thử nghiệm mới để tránh lệnh trùng.`,
            messageEn: `${unresolved.length} UNKNOWN order(s) exist — blocking test order to prevent duplicates.`,
          };
        }
      }

      const baseCid = normalizeBitgetClientOid(clientOid, 'dtest');
      const entryCid = normalizeBitgetClientOid(`${baseCid}_e`, 'dte');
      const closeCid = normalizeBitgetClientOid(`${baseCid}_c`, 'dtc');

      const [inst, bal] = await Promise.all([
        activeAdapter.getInstrument(symbol),
        activeAdapter.getBalance(),
      ]);
      const minQty = computeMinDemoOrderQty(inst, refPrice || 0);
      const spec = validateDemoOrderSpec({
        instrument: { ...inst, lastPrice: refPrice || 0 },
        side,
        qty: minQty,
        price: refPrice || null,
        leverage,
        marginMode,
        availableMargin: bal?.available ?? null,
        stopLoss,
        takeProfit,
      });
      if (!spec.ok) {
        return {
          ok: false,
          status: 400,
          error: spec.errors[0]?.code || 'INVALID_DEMO_ORDER_SPEC',
          messageVi: `Thông số lệnh Demo không hợp lệ: ${spec.errors.map((e) => e.message).join('; ')}`,
          messageEn: `Invalid Demo order specification: ${spec.errors.map((e) => e.message).join('; ')}`,
          validation: spec,
        };
      }

      const steps = {
        validation: { ok: true, spec },
        entryOrder: null,
        fillCheck: null,
        positionCheck: null,
        reduceOnlyClose: null,
        finalReconciliation: null,
      };

      // Step 1: Submit minimum-size entry order (never auto-retries on timeout/network ambiguity).
      const entryRes = await this.executeEntry({
        symbol,
        side,
        orderType: 'market',
        qty: spec.qty,
        price: refPrice || null,
        stopLoss: spec.stopLoss,
        takeProfit: spec.takeProfit,
        marginMode: spec.marginMode === 'crossed' ? 'cross' : 'isolated',
        clientOid: entryCid,
        source: 'Thủ công',
        now,
      });
      steps.entryOrder = entryRes;
      if (!entryRes.ok) {
        return {
          ok: false,
          status: entryRes.status || 502,
          error: entryRes.error || 'DEMO_ENTRY_FAILED',
          unknownOrder: Boolean(entryRes.unknownOrder),
          requiresRecovery: Boolean(entryRes.requiresRecovery),
          safeRetry: false,
          messageVi: entryRes.unknownOrder
            ? `Lệnh mở Demo chưa rõ trạng thái (${entryCid}) — KHÔNG tự gửi lại, hãy chạy đối soát.`
            : `Lệnh mở Demo thất bại: ${entryRes.message || entryRes.error}`,
          messageEn: entryRes.unknownOrder
            ? `Demo entry order status unknown (${entryCid}) — NO automatic retry; run reconciliation.`
            : `Demo entry order failed: ${entryRes.message || entryRes.error}`,
          steps,
        };
      }

      // Step 2: Verify acknowledgement / fill detail via read-only lookup.
      let filledQty = Number(entryRes.filledQty || spec.qty);
      try {
        const detail = await activeAdapter.getOrderDetail({
          symbol,
          orderId: entryRes.orderId || null,
          clientOid: entryRes.clientOid || entryCid,
        });
        steps.fillCheck = detail;
        if (Number(detail?.filledQty || 0) > 0) filledQty = Number(detail.filledQty);
      } catch (err) {
        steps.fillCheck = { ok: false, error: err?.code || 'ORDER_DETAIL_FAILED', message: err?.message };
      }

      // Step 3: Verify exchange position exists.
      try {
        const positions = await activeAdapter.getPositions({ symbol });
        steps.positionCheck = { ok: true, count: positions.length, items: positions };
      } catch (err) {
        steps.positionCheck = { ok: false, error: err?.code || 'POSITION_CHECK_FAILED', message: err?.message };
      }

      // Step 4: Close strictly reduce-only using exact filled quantity.
      const exitRes = await this.executeExit({
        symbol,
        side: side === 1 || String(side).toLowerCase() === 'buy' || String(side).toLowerCase() === 'long' ? 1 : -1,
        qty: filledQty,
        orderType: 'market',
        clientOid: closeCid,
        source: 'Thủ công',
        now: nowFn(),
      });
      steps.reduceOnlyClose = exitRes;

      // Step 5: Final read-only reconciliation.
      const recon = await this.reconcile(workspaceState || { pair: symbol, base: 100, cash: 100, positions: {} }, symbol, nowFn());
      steps.finalReconciliation = recon;

      const allOk = Boolean(entryRes.ok && exitRes.ok && recon.ok);
      return {
        ok: allOk,
        mode: activeAdapter.mode,
        apiVersion: activeAdapter.getApiVersion ? activeAdapter.getApiVersion() : null,
        clientOid: baseCid,
        entryClientOid: entryRes.clientOid || entryCid,
        closeClientOid: exitRes.clientOid || closeCid,
        filledQty,
        steps,
        messageVi: allOk
          ? `Hoàn tất thử nghiệm lệnh Demo tối thiểu (${filledQty} ${symbol}): mở, xác nhận khớp, đóng reduce-only và đối soát.`
          : `Thử nghiệm Demo chưa hoàn tất trọn vẹn — kiểm tra chi tiết từng bước và đối soát thủ công.`,
        messageEn: allOk
          ? `Minimum-size Demo order test completed (${filledQty} ${symbol}): entry, fill check, reduce-only close, and final reconciliation.`
          : `Demo order test did not finish cleanly — inspect step details and reconcile manually.`,
        checkedAt: nowFn(),
      };
    },
    async reconcile(workspaceState, symbol = null, now = nowFn()) {
      const recovery =
        activeAdapter.mode !== 'paper'
          ? await this.recoverUnknownOrders({ symbol, limit: 50, now })
          : { checked: 0, recovered: 0, stillUnknown: 0, cancelled: 0, items: [] };
      const report = await reconcileExchangeState({
        adapter: activeAdapter,
        workspaceState,
        symbol,
        now,
        readOnlyPreview: true,
      });
      const unknownOrders =
        hasDurableLedger && typeof storage.listUnknownOrders === 'function'
          ? await storage.listUnknownOrders({
              mode: activeAdapter.mode === 'bitget-demo' ? 'bitget-demo' : null,
              limit: 50,
            })
          : [];
      return {
        ...report,
        synced: report.synced && unknownOrders.length === 0,
        unknownOrders,
        recovery,
      };
    },
  };
}
