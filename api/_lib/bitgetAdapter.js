import crypto from 'node:crypto';
import {
  ALLOWED_SYMBOLS,
  DEFAULT_EXECUTION_MODE,
  EXECUTION_MODES,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
} from './constants.js';

const BITGET_BASE_URL = 'https://api.bitget.com';
const BITGET_PRODUCT_TYPE = 'USDT-FUTURES';
const DEFAULT_TIMEOUT_MS = 8000;

export function buildBitgetSignature({ timestamp, method, requestPath, query = '', body = '', secret }) {
  if (!secret || typeof secret !== 'string') {
    const err = new Error('Thiếu secret ký HMAC phía server.');
    err.code = 'EXCHANGE_NOT_CONFIGURED';
    err.status = 503;
    throw err;
  }
  const upperMethod = String(method || 'GET').toUpperCase();
  const qStr = query ? (query.startsWith('?') ? query : `?${query}`) : '';
  const bodyStr = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : '';
  const prehash = `${timestamp}${upperMethod}${requestPath}${qStr}${bodyStr}`;
  return crypto.createHmac('sha256', secret).update(prehash).digest('base64');
}

export function resolveExecutionMode(env = process.env) {
  const requested = String(env?.EXECUTION_MODE || DEFAULT_EXECUTION_MODE).trim().toLowerCase();
  if (!EXECUTION_MODES.includes(requested)) return 'paper';
  if (requested === 'live' && (LIVE_TRADING_ENABLED !== true || PAPER_ONLY === true)) {
    return 'paper';
  }
  return requested;
}

export function readBitgetCredentials(mode = 'bitget-demo', env = process.env) {
  if (mode === 'live') {
    return {
      configured: Boolean(env?.BITGET_LIVE_API_KEY && env?.BITGET_LIVE_API_SECRET && env?.BITGET_LIVE_PASSPHRASE),
      apiKey: env?.BITGET_LIVE_API_KEY || '',
      apiSecret: env?.BITGET_LIVE_API_SECRET || '',
      passphrase: env?.BITGET_LIVE_PASSPHRASE || '',
    };
  }
  return {
    configured: Boolean(env?.BITGET_DEMO_API_KEY && env?.BITGET_DEMO_API_SECRET && env?.BITGET_DEMO_PASSPHRASE),
    apiKey: env?.BITGET_DEMO_API_KEY || '',
    apiSecret: env?.BITGET_DEMO_API_SECRET || '',
    passphrase: env?.BITGET_DEMO_PASSPHRASE || '',
  };
}

function normalizeBitgetError(code, msg, status = 502) {
  const err = new Error(msg || `Bitget API error (${code || status}).`);
  err.code = code || 'EXCHANGE_ERROR';
  err.status = status;
  return err;
}

function makeClientOid(prefix = 'nexo') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`.slice(0, 64);
}

function ensureSymbol(symbol) {
  const sym = String(symbol || '').toUpperCase();
  if (!ALLOWED_SYMBOLS.includes(sym)) {
    const err = new Error(`Cặp giao dịch không được hỗ trợ: ${sym}`);
    err.code = 'INVALID_SYMBOL';
    err.status = 400;
    throw err;
  }
  return sym;
}

function assertNoWithdrawalEndpoint(requestPath) {
  const p = String(requestPath || '').toLowerCase();
  if (p.includes('withdraw') || p.includes('transfer')) {
    const err = new Error('NEXO nghiêm cấm quyền rút tiền hoặc chuyển quỹ nội bộ.');
    err.code = 'WITHDRAWAL_FORBIDDEN';
    err.status = 403;
    throw err;
  }
}

export function createBitgetDemoAdapter({
  fetchFn = globalThis.fetch,
  env = process.env,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  nowFn = Date.now,
} = {}) {
  const mode = 'bitget-demo';

  async function signedRequest({ method = 'GET', path, query = '', body = null }) {
    assertNoWithdrawalEndpoint(path);
    const creds = readBitgetCredentials(mode, env);
    if (!creds.configured) {
      const err = new Error('Chưa cấu hình biến môi trường Bitget Demo (BITGET_DEMO_API_KEY/SECRET/PASSPHRASE).');
      err.code = 'BITGET_DEMO_NOT_CONFIGURED';
      err.status = 503;
      throw err;
    }
    if (typeof fetchFn !== 'function') {
      const err = new Error('Thiếu fetch runtime để kết nối Bitget Demo.');
      err.code = 'FETCH_UNAVAILABLE';
      err.status = 503;
      throw err;
    }

    const timestamp = String(nowFn());
    const bodyStr = body ? JSON.stringify(body) : '';
    const qStr = query ? (query.startsWith('?') ? query : `?${query}`) : '';
    const sign = buildBitgetSignature({
      timestamp,
      method,
      requestPath: path,
      query: qStr,
      body: bodyStr,
      secret: creds.apiSecret,
    });

    const headers = {
      'Content-Type': 'application/json',
      'ACCESS-KEY': creds.apiKey,
      'ACCESS-SIGN': sign,
      'ACCESS-TIMESTAMP': timestamp,
      'ACCESS-PASSPHRASE': creds.passphrase,
      // Mandatory Bitget Demo / Simulated trading header — never transmits real funds.
      paptrading: '1',
      locale: 'en-US',
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchFn(`${BITGET_BASE_URL}${path}${qStr}`, {
        method,
        headers,
        ...(bodyStr ? { body: bodyStr } : {}),
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort')) {
        throw normalizeBitgetError('EXCHANGE_TIMEOUT', `Bitget Demo timeout sau ${timeoutMs}ms.`, 504);
      }
      throw normalizeBitgetError('EXCHANGE_NETWORK_ERROR', err?.message || 'Lỗi mạng khi gọi Bitget Demo.', 503);
    } finally {
      clearTimeout(timer);
    }

    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      throw normalizeBitgetError(
        payload?.code || `HTTP_${res.status}`,
        payload?.msg || `Bitget Demo HTTP ${res.status}`,
        res.status >= 400 && res.status < 600 ? res.status : 502
      );
    }
    if (payload && payload.code !== undefined && String(payload.code) !== '00000') {
      throw normalizeBitgetError(String(payload.code), payload.msg || 'Bitget Demo từ chối yêu cầu.', 502);
    }
    return payload?.data ?? payload;
  }

  return {
    mode,
    isLive: false,
    isConfigured() {
      return readBitgetCredentials(mode, env).configured;
    },
    getStatus() {
      return {
        mode,
        configured: readBitgetCredentials(mode, env).configured,
        demoHeader: 'paptrading:1',
        withdrawalAllowed: false,
        liveTradingEnabled: false,
        paperOnly: PAPER_ONLY,
      };
    },
    async placeOrder({
      symbol,
      side, // 1 | -1 | 'buy' | 'sell'
      orderType = 'market', // 'market' | 'limit'
      qty,
      price = null,
      reduceOnly = false,
      clientOid = null,
      stopLoss = null,
      takeProfit = null,
      marginMode = 'isolated',
    }) {
      const sym = ensureSymbol(symbol);
      const size = Number(qty);
      if (!Number.isFinite(size) || size <= 0) {
        throw normalizeBitgetError('INVALID_QTY', 'Khối lượng lệnh không hợp lệ.', 400);
      }
      const normalizedSide = side === 1 || String(side).toLowerCase() === 'buy' ? 'buy' : 'sell';
      const normalizedType = String(orderType).toLowerCase() === 'limit' ? 'limit' : 'market';
      if (normalizedType === 'limit' && (!Number.isFinite(Number(price)) || Number(price) <= 0)) {
        throw normalizeBitgetError('INVALID_PRICE', 'Lệnh Limit bắt buộc có giá hợp lệ.', 400);
      }
      const cid = clientOid ? String(clientOid).slice(0, 64) : makeClientOid('nexo_demo');
      const body = {
        symbol: sym,
        productType: BITGET_PRODUCT_TYPE,
        marginMode: marginMode === 'cross' ? 'crossed' : 'isolated',
        marginCoin: 'USDT',
        size: String(size),
        side: normalizedSide,
        orderType: normalizedType,
        reduceOnly: reduceOnly ? 'YES' : 'NO',
        clientOid: cid,
        ...(normalizedType === 'limit' ? { price: String(Number(price)), force: 'gtc' } : {}),
        ...(Number.isFinite(Number(stopLoss)) && Number(stopLoss) > 0
          ? { presetStopLossPrice: String(Number(stopLoss)) }
          : {}),
        ...(Number.isFinite(Number(takeProfit)) && Number(takeProfit) > 0
          ? { presetStopSurplusPrice: String(Number(takeProfit)) }
          : {}),
      };
      const data = await signedRequest({
        method: 'POST',
        path: '/api/v2/mix/order/place-order',
        body,
      });
      return {
        ok: true,
        mode,
        orderId: data?.orderId || null,
        clientOid: data?.clientOid || cid,
        reduceOnly: Boolean(reduceOnly),
        raw: data,
      };
    },
    async cancelOrder({ symbol, orderId = null, clientOid = null }) {
      const sym = ensureSymbol(symbol);
      if (!orderId && !clientOid) {
        throw normalizeBitgetError('INVALID_ORDER_ID', 'Cần orderId hoặc clientOid để hủy lệnh.', 400);
      }
      const data = await signedRequest({
        method: 'POST',
        path: '/api/v2/mix/order/cancel-order',
        body: {
          symbol: sym,
          productType: BITGET_PRODUCT_TYPE,
          ...(orderId ? { orderId: String(orderId) } : {}),
          ...(clientOid ? { clientOid: String(clientOid) } : {}),
        },
      });
      return { ok: true, mode, orderId: data?.orderId || orderId, clientOid: data?.clientOid || clientOid, raw: data };
    },
    async getOrderDetail({ symbol, orderId = null, clientOid = null }) {
      const sym = ensureSymbol(symbol);
      const params = new URLSearchParams({ symbol: sym, productType: BITGET_PRODUCT_TYPE });
      if (orderId) params.set('orderId', String(orderId));
      if (clientOid) params.set('clientOid', String(clientOid));
      const data = await signedRequest({
        method: 'GET',
        path: '/api/v2/mix/order/detail',
        query: params.toString(),
      });
      const baseVol = Number(data?.baseVolume || 0);
      const size = Number(data?.size || 0);
      const status = String(data?.state || '').toLowerCase();
      return {
        ok: true,
        mode,
        orderId: data?.orderId || orderId,
        clientOid: data?.clientOid || clientOid,
        status:
          status === 'filled' || (size > 0 && baseVol >= size - 1e-9)
            ? 'FILLED'
            : status === 'partially_filled' || (baseVol > 0 && baseVol < size)
              ? 'PARTIAL'
              : status === 'canceled' || status === 'cancelled'
                ? 'CANCELLED'
                : 'OPEN',
        orderedQty: size,
        filledQty: baseVol,
        remainingQty: Math.max(0, size - baseVol),
        avgPrice: Number(data?.priceAvg || data?.price || 0),
        fee: Number(data?.fee || 0),
        raw: data,
      };
    },
    async getBalance() {
      const params = new URLSearchParams({ productType: BITGET_PRODUCT_TYPE });
      const data = await signedRequest({
        method: 'GET',
        path: '/api/v2/mix/account/accounts',
        query: params.toString(),
      });
      const rows = Array.isArray(data) ? data : [];
      const usdt = rows.find((r) => String(r?.marginCoin).toUpperCase() === 'USDT') || rows[0] || {};
      return {
        ok: true,
        mode,
        marginCoin: 'USDT',
        equity: Number(usdt.accountEquity ?? usdt.usdtEquity ?? 0),
        available: Number(usdt.available ?? 0),
        locked: Number(usdt.locked ?? 0),
        unrealizedPL: Number(usdt.unrealizedPL ?? 0),
      };
    },
    async getPositions({ symbol = null } = {}) {
      const params = new URLSearchParams({ productType: BITGET_PRODUCT_TYPE, marginCoin: 'USDT' });
      if (symbol) params.set('symbol', ensureSymbol(symbol));
      const data = await signedRequest({
        method: 'GET',
        path: '/api/v2/mix/position/all-position',
        query: params.toString(),
      });
      const rows = Array.isArray(data) ? data : [];
      return rows
        .map((r) => ({
          symbol: r.symbol,
          side: String(r.holdSide).toLowerCase() === 'short' ? -1 : 1,
          qty: Number(r.total ?? r.available ?? 0),
          entry: Number(r.openPriceAvg ?? r.averageOpenPrice ?? 0),
          margin: Number(r.marginSize ?? 0),
          leverage: Number(r.leverage ?? 1),
          unrealizedPL: Number(r.unrealizedPL ?? 0),
          stopLoss: Number(r.stopLoss ?? 0) || null,
          takeProfit: Number(r.takeProfit ?? 0) || null,
        }))
        .filter((p) => p.qty > 0);
    },
    async getFills({ symbol = null, limit = 50 } = {}) {
      const params = new URLSearchParams({ productType: BITGET_PRODUCT_TYPE, limit: String(Math.min(100, Math.max(1, limit))) });
      if (symbol) params.set('symbol', ensureSymbol(symbol));
      const data = await signedRequest({
        method: 'GET',
        path: '/api/v2/mix/order/fills',
        query: params.toString(),
      });
      const list = Array.isArray(data?.fillList) ? data.fillList : Array.isArray(data) ? data : [];
      return list.map((f) => ({
        tradeId: f.tradeId,
        orderId: f.orderId,
        symbol: f.symbol,
        side: String(f.side).toLowerCase() === 'sell' ? -1 : 1,
        qty: Number(f.baseVolume ?? f.size ?? 0),
        price: Number(f.price ?? 0),
        fee: Number(f.feeDetail?.[0]?.totalFee ?? f.fee ?? 0),
        funding: Number(f.funding ?? 0),
        profit: Number(f.profit ?? 0),
        ts: Number(f.cTime ?? nowFn()),
      }));
    },
    async closePosition({ symbol, side, qty, orderType = 'market', price = null, clientOid = null }) {
      const exitSide = side === 1 || String(side).toLowerCase() === 'long' ? 'sell' : 'buy';
      return this.placeOrder({
        symbol,
        side: exitSide,
        orderType,
        qty,
        price,
        reduceOnly: true,
        clientOid: clientOid || makeClientOid('nexo_close'),
      });
    },
  };
}

export function createPaperAdapter() {
  return {
    mode: 'paper',
    isLive: false,
    isConfigured() {
      return true;
    },
    getStatus() {
      return {
        mode: 'paper',
        configured: true,
        demoHeader: null,
        withdrawalAllowed: false,
        liveTradingEnabled: false,
        paperOnly: true,
      };
    },
    async placeOrder({ symbol, side, orderType = 'market', qty, price = null, reduceOnly = false, clientOid = null }) {
      const sym = ensureSymbol(symbol);
      return {
        ok: true,
        mode: 'paper',
        orderId: `paper_${makeClientOid('ord')}`,
        clientOid: clientOid || makeClientOid('paper'),
        symbol: sym,
        side: side === 1 || String(side).toLowerCase() === 'buy' ? 'buy' : 'sell',
        orderType,
        qty: Number(qty),
        price: price != null ? Number(price) : null,
        reduceOnly: Boolean(reduceOnly),
        status: orderType === 'limit' ? 'OPEN' : 'FILLED',
      };
    },
    async cancelOrder({ orderId, clientOid }) {
      return { ok: true, mode: 'paper', orderId, clientOid, status: 'CANCELLED' };
    },
    async getOrderDetail({ orderId, clientOid }) {
      return { ok: true, mode: 'paper', orderId, clientOid, status: 'FILLED', orderedQty: 0, filledQty: 0, remainingQty: 0, avgPrice: 0, fee: 0 };
    },
    async getBalance(localState = null) {
      return {
        ok: true,
        mode: 'paper',
        marginCoin: 'USDT',
        equity: Number(localState?.cash ?? 100),
        available: Number(localState?.cash ?? 100),
        locked: 0,
        unrealizedPL: 0,
      };
    },
    async getPositions(localState = null) {
      const pos = localState?.positions || {};
      return Object.values(pos)
        .filter(Boolean)
        .map((p) => ({
          symbol: localState?.pair || 'ZECUSDT',
          side: p.side,
          qty: p.qty,
          entry: p.entry,
          margin: p.margin,
          leverage: p.cfg?.lev ?? 1,
          unrealizedPL: 0,
          stopLoss: p.stop ?? null,
          takeProfit: p.cfg?.manualProtection?.target ?? null,
        }));
    },
    async getFills() {
      return [];
    },
    async closePosition({ symbol, side, qty, orderType = 'market', price = null, clientOid = null }) {
      return this.placeOrder({
        symbol,
        side: side === 1 ? 'sell' : 'buy',
        orderType,
        qty,
        price,
        reduceOnly: true,
        clientOid: clientOid || makeClientOid('pclose'),
      });
    },
  };
}

export function createLiveAdapter() {
  const deny = () => {
    const err = new Error('LIVE TRADING đang bị khóa cứng (LIVE_TRADING_ENABLED=false, PAPER_ONLY=true).');
    err.code = 'LIVE_TRADING_DISABLED';
    err.status = 403;
    throw err;
  };
  return {
    mode: 'live',
    isLive: true,
    isConfigured() {
      return false;
    },
    getStatus() {
      return {
        mode: 'live',
        configured: false,
        locked: true,
        withdrawalAllowed: false,
        liveTradingEnabled: false,
        paperOnly: true,
      };
    },
    placeOrder: async () => deny(),
    cancelOrder: async () => deny(),
    getOrderDetail: async () => deny(),
    getBalance: async () => deny(),
    getPositions: async () => deny(),
    getFills: async () => deny(),
    closePosition: async () => deny(),
  };
}

export function createExchangeAdapter(mode = resolveExecutionMode(), options = {}) {
  const normalized = String(mode || 'paper').toLowerCase();
  if (normalized === 'live') {
    if (LIVE_TRADING_ENABLED !== true || PAPER_ONLY === true) {
      return createLiveAdapter();
    }
    return createLiveAdapter();
  }
  if (normalized === 'bitget-demo') {
    return createBitgetDemoAdapter(options);
  }
  return createPaperAdapter();
}

export async function reconcileExchangeState({ adapter, workspaceState, symbol = null, now = Date.now() }) {
  const localPositions = Object.entries(workspaceState?.positions || {})
    .filter(([, p]) => Boolean(p))
    .map(([source, p]) => ({
      source,
      symbol: workspaceState?.pair || 'ZECUSDT',
      side: p.side,
      qty: Number(p.qty || 0),
      entry: Number(p.entry || 0),
    }));

  if (!adapter || adapter.mode === 'paper') {
    return {
      ok: true,
      mode: 'paper',
      synced: true,
      mismatches: [],
      localPositions,
      exchangePositions: localPositions,
      exchangeBalance: {
        equity: Number(workspaceState?.cash ?? 100),
        available: Number(workspaceState?.cash ?? 100),
      },
      checkedAt: now,
    };
  }

  const [exchangeBalance, exchangePositions] = await Promise.all([
    adapter.getBalance(),
    adapter.getPositions({ symbol: symbol || workspaceState?.pair || undefined }),
  ]);

  const mismatches = [];
  const localBySide = new Map();
  for (const lp of localPositions) {
    const k = `${lp.symbol}:${lp.side}`;
    localBySide.set(k, (localBySide.get(k) || 0) + lp.qty);
  }
  const exBySide = new Map();
  for (const ep of exchangePositions) {
    const k = `${ep.symbol}:${ep.side}`;
    exBySide.set(k, (exBySide.get(k) || 0) + ep.qty);
  }

  const keys = new Set([...localBySide.keys(), ...exBySide.keys()]);
  for (const k of keys) {
    const lq = localBySide.get(k) || 0;
    const eq = exBySide.get(k) || 0;
    if (Math.abs(lq - eq) > 1e-6) {
      mismatches.push({
        key: k,
        localQty: lq,
        exchangeQty: eq,
        delta: Number((eq - lq).toFixed(8)),
      });
    }
  }

  return {
    ok: true,
    mode: adapter.mode,
    synced: mismatches.length === 0,
    mismatches,
    localPositions,
    exchangePositions,
    exchangeBalance,
    checkedAt: now,
  };
}
