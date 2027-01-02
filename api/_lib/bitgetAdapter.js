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
const BITGET_API_VERSIONS = ['auto', 'v3-uta', 'v2-mix'];

const AUTH_ERROR_CODES = new Set([
  '40001', '40002', '40003', '40004', '40005', '40006', '40007', '40008',
  '40009', '40010', '40011', '40012', '40014', '40017', '40018', '40019',
  '40037', '40099', 'HTTP_401', 'HTTP_403',
]);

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

export function resolveBitgetApiVersion(env = process.env) {
  const raw = String(env?.BITGET_DEMO_API_VERSION || 'auto').trim().toLowerCase();
  if (BITGET_API_VERSIONS.includes(raw)) return raw;
  return 'auto';
}

// Bitget V3 UTA strictly enforces clientOid matching ^[0-9A-Za-z_:\-\+\s]{1,32}$.
// Keep deterministic compression for >32-char IDs so idempotency stays intact across retries.
export function normalizeBitgetClientOid(input, prefix = 'nexo') {
  const cleaned = String(input || '')
    .trim()
    .replace(/[^0-9A-Za-z_:\-+]/g, '_');
  if (cleaned.length >= 1 && cleaned.length <= 32) return cleaned;
  if (cleaned.length > 32) {
    const hash = crypto.createHash('sha256').update(cleaned).digest('hex').slice(0, 12);
    return `${cleaned.slice(0, 19)}_${hash}`.slice(0, 32);
  }
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString('hex');
  return `${prefix.replace(/[^0-9A-Za-z_]/g, '').slice(0, 8)}_${ts}_${rand}`.slice(0, 32);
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
  err.code = String(code || 'EXCHANGE_ERROR');
  err.status = status;
  return err;
}

function isAuthError(err) {
  const code = String(err?.code || '').toUpperCase();
  const status = Number(err?.status || 0);
  if (AUTH_ERROR_CODES.has(code) || status === 401 || status === 403) return true;
  return /apikey|api key|sign|passphrase|permission|invalid.*access|ip/i.test(String(err?.message || ''));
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

function roundDownToScale(value, scale) {
  const d = Math.max(0, Math.min(8, Number.isFinite(Number(scale)) ? Math.floor(Number(scale)) : 4));
  const f = 10 ** d;
  return Math.floor((Number(value) + 1e-12) * f) / f;
}

function roundUpToScale(value, scale) {
  const d = Math.max(0, Math.min(8, Number.isFinite(Number(scale)) ? Math.floor(Number(scale)) : 4));
  const f = 10 ** d;
  return Math.ceil((Number(value) - 1e-12) * f) / f;
}

function normalizeOrderStatus(rawState, size = 0, filled = 0) {
  const s = String(rawState || '').toLowerCase();
  if (s === 'filled' || (size > 0 && filled >= size - 1e-9)) return 'FILLED';
  if (s === 'partially_filled' || (filled > 0 && filled < size)) return 'PARTIAL';
  if (s === 'canceled' || s === 'cancelled' || s === 'rejected') return 'CANCELLED';
  return 'OPEN';
}

export function validateDemoOrderSpec({
  instrument,
  side = 'buy',
  qty,
  price = null,
  leverage = 5,
  marginMode = 'isolated',
  availableMargin = null,
  stopLoss = null,
  takeProfit = null,
} = {}) {
  const errors = [];
  const warnings = [];
  const numScale = Number.isFinite(Number(instrument?.tradeNumScale)) ? Number(instrument.tradeNumScale) : 4;
  const priceScale = Number.isFinite(Number(instrument?.priceScale)) ? Number(instrument.priceScale) : 4;
  const minQty = Number(instrument?.minTradeNum || 0);
  const maxQty = Number(instrument?.maxTradeNum || 0);
  const minAmount = Number(instrument?.minTradeAmount || 0);
  const minLev = Number(instrument?.minLeverage || 1);
  const maxLev = Number(instrument?.maxLeverage || 20);

  if (instrument?.symbolStatus && String(instrument.symbolStatus).toLowerCase() !== 'normal') {
    errors.push({ code: 'SYMBOL_NOT_TRADING', message: `Symbol status is ${instrument.symbolStatus}` });
  }

  const lev = Number(leverage);
  if (!Number.isFinite(lev) || lev < minLev || lev > maxLev) {
    errors.push({ code: 'INVALID_LEVERAGE', message: `Leverage ${leverage} outside [${minLev}, ${maxLev}]` });
  }

  const nQty = Number(qty);
  if (!Number.isFinite(nQty) || nQty <= 0) {
    errors.push({ code: 'INVALID_QTY', message: 'Order quantity must be positive.' });
  } else {
    if (minQty > 0 && nQty + 1e-12 < minQty) {
      errors.push({ code: 'QTY_BELOW_MIN', message: `Quantity ${nQty} < minTradeNum ${minQty}` });
    }
    if (maxQty > 0 && nQty > maxQty) {
      errors.push({ code: 'QTY_ABOVE_MAX', message: `Quantity ${nQty} > maxTradeNum ${maxQty}` });
    }
    const rounded = roundDownToScale(nQty, numScale);
    if (Math.abs(rounded - nQty) > 1e-10) {
      warnings.push({ code: 'QTY_PRECISION_ROUNDED', message: `Quantity ${nQty} adjusted to scale ${numScale} -> ${rounded}` });
    }
  }

  const refPrice = Number(price || instrument?.lastPrice || 0);
  const notional = Number.isFinite(refPrice) && refPrice > 0 && Number.isFinite(nQty) && nQty > 0 ? nQty * refPrice : null;
  if (minAmount > 0 && notional !== null && notional + 1e-8 < minAmount) {
    errors.push({ code: 'NOTIONAL_BELOW_MIN', message: `Notional ${notional.toFixed(4)} < minTradeAmount ${minAmount}` });
  }

  const estimatedMargin = notional !== null && Number.isFinite(lev) && lev > 0 ? notional / lev : null;
  if (estimatedMargin !== null && Number.isFinite(Number(availableMargin)) && Number(availableMargin) >= 0) {
    if (estimatedMargin > Number(availableMargin)) {
      errors.push({ code: 'INSUFFICIENT_DEMO_MARGIN', message: `Estimated margin ${estimatedMargin.toFixed(4)} > available ${Number(availableMargin).toFixed(4)}` });
    }
  }

  const isLong = side === 1 || String(side).toLowerCase() === 'buy' || String(side).toLowerCase() === 'long';
  const sl = stopLoss != null ? Number(stopLoss) : null;
  const tp = takeProfit != null ? Number(takeProfit) : null;
  if (sl != null && (!Number.isFinite(sl) || sl <= 0)) {
    errors.push({ code: 'INVALID_STOP_LOSS', message: 'Stop loss must be positive.' });
  } else if (sl != null && refPrice > 0) {
    if (isLong && sl >= refPrice) errors.push({ code: 'INVALID_SL_SIDE', message: 'LONG stop loss must be below entry price.' });
    if (!isLong && sl <= refPrice) errors.push({ code: 'INVALID_SL_SIDE', message: 'SHORT stop loss must be above entry price.' });
  }
  if (tp != null && (!Number.isFinite(tp) || tp <= 0)) {
    errors.push({ code: 'INVALID_TAKE_PROFIT', message: 'Take profit must be positive.' });
  } else if (tp != null && refPrice > 0) {
    if (isLong && tp <= refPrice) errors.push({ code: 'INVALID_TP_SIDE', message: 'LONG take profit must be above entry price.' });
    if (!isLong && tp >= refPrice) errors.push({ code: 'INVALID_TP_SIDE', message: 'SHORT take profit must be below entry price.' });
  }

  return {
    ok: errors.length === 0,
    symbol: instrument?.symbol || null,
    marginMode: marginMode === 'cross' ? 'crossed' : 'isolated',
    leverage: lev,
    qty: Number.isFinite(nQty) ? roundDownToScale(nQty, numScale) : 0,
    price: Number.isFinite(refPrice) && refPrice > 0 ? roundDownToScale(refPrice, priceScale) : null,
    stopLoss: sl != null && Number.isFinite(sl) && sl > 0 ? roundDownToScale(sl, priceScale) : null,
    takeProfit: tp != null && Number.isFinite(tp) && tp > 0 ? roundDownToScale(tp, priceScale) : null,
    notional: notional != null ? Number(notional.toFixed(6)) : null,
    estimatedMargin: estimatedMargin != null ? Number(estimatedMargin.toFixed(6)) : null,
    precision: { tradeNumScale: numScale, priceScale, minTradeNum: minQty, maxTradeNum: maxQty, minTradeAmount: minAmount },
    errors,
    warnings,
  };
}

export function computeMinDemoOrderQty(instrument, refPrice = 0) {
  const scale = Number.isFinite(Number(instrument?.tradeNumScale)) ? Number(instrument.tradeNumScale) : 4;
  const minNum = Number(instrument?.minTradeNum || 0);
  const minAmount = Number(instrument?.minTradeAmount || 0);
  let qty = minNum > 0 ? minNum : 10 ** -Math.min(4, Math.max(0, scale));
  if (minAmount > 0 && Number.isFinite(Number(refPrice)) && Number(refPrice) > 0) {
    const minByAmount = minAmount / Number(refPrice);
    if (minByAmount > qty) qty = minByAmount;
  }
  return roundUpToScale(qty, scale);
}

export function createBitgetDemoAdapter({
  fetchFn = globalThis.fetch,
  env = process.env,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  nowFn = Date.now,
  apiVersion = resolveBitgetApiVersion(env),
} = {}) {
  const mode = 'bitget-demo';
  const requestedApiVersion = BITGET_API_VERSIONS.includes(String(apiVersion || 'auto').toLowerCase())
    ? String(apiVersion || 'auto').toLowerCase()
    : 'auto';
  let detectedApiVersion = requestedApiVersion === 'auto' ? null : requestedApiVersion;
  let lastAccountSettings = null;
  let lastConnectedAt = null;
  let lastAccountType = null;

  async function requestRaw({ method = 'GET', path, query = '', body = null, signed = true }) {
    assertNoWithdrawalEndpoint(path);
    if (typeof fetchFn !== 'function') {
      throw normalizeBitgetError('FETCH_UNAVAILABLE', 'Thiếu fetch runtime để kết nối Bitget Demo.', 503);
    }

    const qStr = query ? (query.startsWith('?') ? query : `?${query}`) : '';
    const bodyStr = body ? JSON.stringify(body) : '';
    const headers = {
      'Content-Type': 'application/json',
      // Mandatory Bitget Demo / Simulated trading header — never transmits real funds.
      paptrading: '1',
      locale: 'en-US',
    };

    if (signed) {
      const creds = readBitgetCredentials(mode, env);
      if (!creds.configured) {
        throw normalizeBitgetError(
          'BITGET_DEMO_NOT_CONFIGURED',
          'Chưa cấu hình biến môi trường Bitget Demo (BITGET_DEMO_API_KEY/SECRET/PASSPHRASE).',
          503
        );
      }
      const timestamp = String(nowFn());
      const sign = buildBitgetSignature({
        timestamp,
        method,
        requestPath: path,
        query: qStr,
        body: bodyStr,
        secret: creds.apiSecret,
      });
      headers['ACCESS-KEY'] = creds.apiKey;
      headers['ACCESS-SIGN'] = sign;
      headers['ACCESS-TIMESTAMP'] = timestamp;
      headers['ACCESS-PASSPHRASE'] = creds.passphrase;
    }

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

  async function detectAccountType({ force = false } = {}) {
    if (!force && detectedApiVersion && requestedApiVersion !== 'auto') {
      return { apiVersion: detectedApiVersion, accountType: detectedApiVersion === 'v3-uta' ? 'UTA' : 'CLASSIC', settings: lastAccountSettings };
    }
    if (!force && detectedApiVersion && lastAccountSettings) {
      return { apiVersion: detectedApiVersion, accountType: detectedApiVersion === 'v3-uta' ? 'UTA' : 'CLASSIC', settings: lastAccountSettings };
    }

    if (requestedApiVersion === 'v2-mix') {
      const data = await requestRaw({
        method: 'GET',
        path: '/api/v2/mix/account/accounts',
        query: new URLSearchParams({ productType: BITGET_PRODUCT_TYPE }).toString(),
      });
      detectedApiVersion = 'v2-mix';
      lastAccountType = 'CLASSIC';
      lastAccountSettings = { accountMode: 'classic', rows: Array.isArray(data) ? data.length : 0 };
      lastConnectedAt = nowFn();
      return { apiVersion: 'v2-mix', accountType: 'CLASSIC', settings: lastAccountSettings };
    }

    if (requestedApiVersion === 'v3-uta') {
      const data = await requestRaw({ method: 'GET', path: '/api/v3/account/settings' });
      detectedApiVersion = 'v3-uta';
      lastAccountType = 'UTA';
      lastAccountSettings = {
        accountMode: data?.accountMode || 'uta',
        assetMode: data?.assetMode || null,
        accountLevel: data?.accountLevel || null,
        holdMode: data?.holdMode || null,
        stpMode: data?.stpMode || null,
      };
      lastConnectedAt = nowFn();
      return { apiVersion: 'v3-uta', accountType: 'UTA', settings: lastAccountSettings };
    }

    // auto mode: probe official Bitget Demo UTA v3 first; fall back to Classic V2 Mix only if non-auth unsupported error.
    try {
      const data = await requestRaw({ method: 'GET', path: '/api/v3/account/settings' });
      detectedApiVersion = 'v3-uta';
      lastAccountType = 'UTA';
      lastAccountSettings = {
        accountMode: data?.accountMode || 'uta',
        assetMode: data?.assetMode || null,
        accountLevel: data?.accountLevel || null,
        holdMode: data?.holdMode || null,
        stpMode: data?.stpMode || null,
      };
      lastConnectedAt = nowFn();
      return { apiVersion: 'v3-uta', accountType: 'UTA', settings: lastAccountSettings };
    } catch (v3Err) {
      if (isAuthError(v3Err) || String(v3Err?.code || '') === 'BITGET_DEMO_NOT_CONFIGURED' || String(v3Err?.code || '') === 'EXCHANGE_TIMEOUT') {
        throw v3Err;
      }
      const v2Data = await requestRaw({
        method: 'GET',
        path: '/api/v2/mix/account/accounts',
        query: new URLSearchParams({ productType: BITGET_PRODUCT_TYPE }).toString(),
      });
      detectedApiVersion = 'v2-mix';
      lastAccountType = 'CLASSIC';
      lastAccountSettings = {
        accountMode: 'classic',
        rows: Array.isArray(v2Data) ? v2Data.length : 0,
        fallbackFromV3Code: v3Err?.code || null,
      };
      lastConnectedAt = nowFn();
      return { apiVersion: 'v2-mix', accountType: 'CLASSIC', settings: lastAccountSettings };
    }
  }

  async function ensureApiVersion() {
    if (detectedApiVersion) return detectedApiVersion;
    const detected = await detectAccountType();
    return detected.apiVersion;
  }

  async function getInstrumentV3(sym) {
    const data = await requestRaw({
      method: 'GET',
      path: '/api/v3/market/instruments',
      query: new URLSearchParams({ category: BITGET_PRODUCT_TYPE, symbol: sym }).toString(),
      signed: false,
    });
    const rows = Array.isArray(data) ? data : Array.isArray(data?.list) ? data.list : [];
    const item = rows.find((r) => String(r?.symbol || '').toUpperCase() === sym);
    if (!item) {
      throw normalizeBitgetError('INSTRUMENT_NOT_FOUND', `Không tìm thấy thông số hợp đồng ${sym} trên Bitget UTA.`, 404);
    }
    return {
      ok: true,
      apiVersion: 'v3-uta',
      symbol: item.symbol,
      baseCoin: item.baseCoin || null,
      quoteCoin: item.quoteCoin || 'USDT',
      symbolStatus: item.symbolStatus || 'normal',
      minTradeNum: Number(item.minOrderQty ?? item.minTradeNum ?? 0),
      maxTradeNum: Number(item.maxOrderQty ?? item.maxTradeNum ?? item.maxMarketOrderQty ?? 0),
      tradeNumScale: Number(item.quantityPrecision ?? item.tradeNumScale ?? 4),
      priceScale: Number(item.pricePrecision ?? item.priceScale ?? 4),
      minTradeAmount: Number(item.minOrderAmount ?? item.minTradeAmount ?? 0),
      minLeverage: Number(item.minLeverage ?? 1),
      maxLeverage: Number(item.maxLeverage ?? 20),
      fundingInterval: Number(item.fundingInterval ?? 8),
    };
  }

  async function getInstrumentV2(sym) {
    const data = await requestRaw({
      method: 'GET',
      path: '/api/v2/mix/market/contracts',
      query: new URLSearchParams({ productType: BITGET_PRODUCT_TYPE, symbol: sym }).toString(),
      signed: false,
    });
    const rows = Array.isArray(data) ? data : [];
    const item = rows.find((r) => String(r?.symbol || '').toUpperCase() === sym);
    if (!item) {
      throw normalizeBitgetError('INSTRUMENT_NOT_FOUND', `Không tìm thấy thông số hợp đồng ${sym} trên Bitget V2.`, 404);
    }
    return {
      ok: true,
      apiVersion: 'v2-mix',
      symbol: item.symbol,
      baseCoin: item.baseCoin || null,
      quoteCoin: item.quoteCoin || 'USDT',
      symbolStatus: item.symbolStatus || 'normal',
      minTradeNum: Number(item.minTradeNum ?? 0),
      maxTradeNum: Number(item.maxLimitOrderSize ?? item.maxMarketOrderSize ?? 0),
      tradeNumScale: Number(item.volumePlace ?? 4),
      priceScale: Number(item.pricePlace ?? 4),
      minTradeAmount: Number(item.minTradeUSDT ?? 0),
      minLeverage: Number(item.minLever ?? 1),
      maxLeverage: Number(item.maxLever ?? 20),
      fundingInterval: Number(item.fundInterval ?? 8),
    };
  }

  const adapter = {
    mode,
    isLive: false,
    isConfigured() {
      return readBitgetCredentials(mode, env).configured;
    },
    getApiVersion() {
      return detectedApiVersion || requestedApiVersion;
    },
    getStatus() {
      return {
        mode,
        configured: readBitgetCredentials(mode, env).configured,
        apiVersion: detectedApiVersion || requestedApiVersion,
        accountType: lastAccountType,
        demoHeader: 'paptrading:1',
        lastConnectedAt,
        withdrawalAllowed: false,
        liveTradingEnabled: false,
        paperOnly: PAPER_ONLY,
      };
    },
    detectAccountType,
    async getInstrument(symbol) {
      const sym = ensureSymbol(symbol);
      const preferred = await ensureApiVersion();
      try {
        return await (preferred === 'v2-mix' ? getInstrumentV2(sym) : getInstrumentV3(sym));
      } catch (err) {
        if (['25100', '40034', 'INSTRUMENT_NOT_FOUND'].includes(String(err?.code))) {
          throw normalizeBitgetError('DEMO_SYMBOL_UNAVAILABLE', `Bitget Demo không hỗ trợ cặp ${sym} (${preferred}).`, 400);
        }
        throw err;
      }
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
      const cid = normalizeBitgetClientOid(clientOid, 'ndemo');
      const ver = await ensureApiVersion();

      if (ver === 'v3-uta') {
        // Read the actual account mode even for an explicitly configured UTA adapter.
        // Never guess a position side when opening or closing a hedge-mode position.
        let hedgeMode;
        try {
          const account = await detectAccountType({ force: !lastAccountSettings });
          const holdMode = account.settings?.holdMode;
          if (!['hedge_mode', 'one_way_mode'].includes(holdMode)) {
            throw normalizeBitgetError('DEMO_HOLD_MODE_UNKNOWN', 'Không xác định được chế độ vị thế Bitget Demo.', 400);
          }
          hedgeMode = holdMode === 'hedge_mode';
          if (!reduceOnly) {
            const instrument = await adapter.getInstrument(sym);
            if (instrument.symbolStatus && String(instrument.symbolStatus).toLowerCase() !== 'normal') {
              throw normalizeBitgetError('DEMO_SYMBOL_UNAVAILABLE', `Bitget Demo chưa cho phép giao dịch ${sym}.`, 400);
            }
            const balance = await adapter.getBalance();
            if (!Number.isFinite(balance.available) || balance.available <= 0) {
              throw normalizeBitgetError('DEMO_NO_AVAILABLE_BALANCE', 'Ví Bitget Demo không có USDT khả dụng. Số dư PAPER nội bộ không dùng được trên Bitget Demo.', 400);
            }
            if (instrument.minTradeNum > 0 && size < instrument.minTradeNum) {
              throw normalizeBitgetError('QTY_BELOW_MIN', `Khối lượng tối thiểu của ${sym} là ${instrument.minTradeNum}.`, 400);
            }
            if (Math.abs(roundDownToScale(size, instrument.tradeNumScale) - size) > 1e-10) {
              throw normalizeBitgetError('INVALID_QTY_PRECISION', `Khối lượng ${sym} không đúng bước thập phân.`, 400);
            }
          }
        } catch (err) {
          // All failures in this block occur before POST; don't mark them as an unknown exchange order.
          const code = String(err?.code || '');
          const expected = ['DEMO_HOLD_MODE_UNKNOWN', 'DEMO_SYMBOL_UNAVAILABLE', 'DEMO_NO_AVAILABLE_BALANCE', 'QTY_BELOW_MIN', 'INVALID_QTY_PRECISION'];
          throw normalizeBitgetError(expected.includes(code) ? code : 'DEMO_PREFLIGHT_FAILED', err?.message || 'Chưa kiểm tra được Bitget Demo.', 400);
        }
        const positionSide = reduceOnly
          ? (normalizedSide === 'sell' ? 'long' : 'short')
          : (normalizedSide === 'buy' ? 'long' : 'short');
        const body = {
          category: BITGET_PRODUCT_TYPE,
          symbol: sym,
          side: normalizedSide,
          orderType: normalizedType,
          qty: String(size),
          marginMode: marginMode === 'cross' ? 'crossed' : 'isolated',
          ...(hedgeMode ? { posSide: positionSide } : { reduceOnly: reduceOnly ? 'yes' : 'no' }),
          clientOid: cid,
          ...(normalizedType === 'limit' ? { price: String(Number(price)), timeInForce: 'gtc' } : {}),
          ...(Number.isFinite(Number(stopLoss)) && Number(stopLoss) > 0
            ? { stopLoss: String(Number(stopLoss)), slOrderType: 'market' }
            : {}),
          ...(Number.isFinite(Number(takeProfit)) && Number(takeProfit) > 0
            ? { takeProfit: String(Number(takeProfit)), tpOrderType: 'market' }
            : {}),
        };
        const data = await requestRaw({ method: 'POST', path: '/api/v3/trade/place-order', body });
        return {
          ok: true,
          mode,
          apiVersion: 'v3-uta',
          orderId: data?.orderId || null,
          clientOid: data?.clientOid || cid,
          symbol: sym,
          side: normalizedSide,
          orderType: normalizedType,
          qty: size,
          reduceOnly: Boolean(reduceOnly),
          status: normalizedType === 'limit' ? 'OPEN' : 'SUBMITTED',
          raw: data,
        };
      }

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
      const data = await requestRaw({ method: 'POST', path: '/api/v2/mix/order/place-order', body });
      return {
        ok: true,
        mode,
        apiVersion: 'v2-mix',
        orderId: data?.orderId || null,
        clientOid: data?.clientOid || cid,
        symbol: sym,
        side: normalizedSide,
        orderType: normalizedType,
        qty: size,
        reduceOnly: Boolean(reduceOnly),
        status: normalizedType === 'limit' ? 'OPEN' : 'SUBMITTED',
        raw: data,
      };
    },
    async cancelOrder({ symbol, orderId = null, clientOid = null }) {
      const sym = ensureSymbol(symbol);
      if (!orderId && !clientOid) {
        throw normalizeBitgetError('INVALID_ORDER_ID', 'Cần orderId hoặc clientOid để hủy lệnh.', 400);
      }
      const ver = await ensureApiVersion();
      const safeCid = clientOid ? normalizeBitgetClientOid(clientOid, 'ndemo') : null;
      if (ver === 'v3-uta') {
        const data = await requestRaw({
          method: 'POST',
          path: '/api/v3/trade/cancel-order',
          body: {
            category: BITGET_PRODUCT_TYPE,
            symbol: sym,
            ...(orderId ? { orderId: String(orderId) } : {}),
            ...(safeCid ? { clientOid: safeCid } : {}),
          },
        });
        return { ok: true, mode, apiVersion: 'v3-uta', orderId: data?.orderId || orderId, clientOid: data?.clientOid || safeCid, raw: data };
      }
      const data = await requestRaw({
        method: 'POST',
        path: '/api/v2/mix/order/cancel-order',
        body: {
          symbol: sym,
          productType: BITGET_PRODUCT_TYPE,
          ...(orderId ? { orderId: String(orderId) } : {}),
          ...(safeCid ? { clientOid: safeCid } : {}),
        },
      });
      return { ok: true, mode, apiVersion: 'v2-mix', orderId: data?.orderId || orderId, clientOid: data?.clientOid || safeCid, raw: data };
    },
    async getOrderDetail({ symbol, orderId = null, clientOid = null }) {
      const sym = ensureSymbol(symbol);
      const ver = await ensureApiVersion();
      const safeCid = clientOid ? normalizeBitgetClientOid(clientOid, 'ndemo') : null;
      if (ver === 'v3-uta') {
        const params = new URLSearchParams({ category: BITGET_PRODUCT_TYPE, symbol: sym });
        if (orderId) params.set('orderId', String(orderId));
        if (safeCid) params.set('clientOid', safeCid);
        const data = await requestRaw({
          method: 'GET',
          path: '/api/v3/trade/order-info',
          query: params.toString(),
        });
        const item = Array.isArray(data) ? data[0] : data;
        const size = Number(item?.qty ?? item?.size ?? 0);
        const filled = Number(item?.cumExecQty ?? item?.baseVolume ?? 0);
        return {
          ok: true,
          mode,
          apiVersion: 'v3-uta',
          orderId: item?.orderId || orderId,
          clientOid: item?.clientOid || safeCid,
          status: normalizeOrderStatus(item?.orderStatus ?? item?.state, size, filled),
          orderedQty: size,
          filledQty: filled,
          remainingQty: Math.max(0, size - filled),
          avgPrice: Number(item?.avgPrice ?? item?.priceAvg ?? item?.price ?? 0),
          fee: Number(item?.fee ?? item?.cumExecFee ?? 0),
          raw: item,
        };
      }
      const params = new URLSearchParams({ symbol: sym, productType: BITGET_PRODUCT_TYPE });
      if (orderId) params.set('orderId', String(orderId));
      if (safeCid) params.set('clientOid', safeCid);
      const data = await requestRaw({
        method: 'GET',
        path: '/api/v2/mix/order/detail',
        query: params.toString(),
      });
      const baseVol = Number(data?.baseVolume || 0);
      const size = Number(data?.size || 0);
      return {
        ok: true,
        mode,
        apiVersion: 'v2-mix',
        orderId: data?.orderId || orderId,
        clientOid: data?.clientOid || safeCid,
        status: normalizeOrderStatus(data?.state, size, baseVol),
        orderedQty: size,
        filledQty: baseVol,
        remainingQty: Math.max(0, size - baseVol),
        avgPrice: Number(data?.priceAvg || data?.price || 0),
        fee: Number(data?.fee || 0),
        raw: data,
      };
    },
    // Conservative account-wide check used exclusively for changing profile.
    // Never infer an empty account from an unrecognized response shape.
    async checkFlatAccount() {
      const ver = await ensureApiVersion();
      const uta = ver === 'v3-uta';
      const checks = uta
        ? [
            {
              step: 'positions',
              path: '/api/v3/position/current-position',
              query: new URLSearchParams({ category: BITGET_PRODUCT_TYPE }).toString(),
              pick: (x) => (Array.isArray(x) ? x : x?.list),
            },
            {
              step: 'open_orders',
              path: '/api/v3/trade/unfilled-orders',
              query: new URLSearchParams({ category: BITGET_PRODUCT_TYPE }).toString(),
              pick: (x) => (Array.isArray(x) ? x : x?.list),
            },
            {
              step: 'strategy_orders',
              path: '/api/v3/trade/unfilled-strategy-orders',
              query: new URLSearchParams({ category: BITGET_PRODUCT_TYPE }).toString(),
              pick: (x) => (Array.isArray(x) ? x : x?.list),
            },
          ]
        : [
            {
              step: 'positions',
              path: '/api/v2/mix/position/all-position',
              query: new URLSearchParams({ productType: BITGET_PRODUCT_TYPE, marginCoin: 'USDT' }).toString(),
              pick: (x) => (Array.isArray(x) ? x : x?.list),
            },
            {
              step: 'open_orders',
              path: '/api/v2/mix/order/orders-pending',
              query: new URLSearchParams({ productType: BITGET_PRODUCT_TYPE }).toString(),
              pick: (x) => (Array.isArray(x) ? x : x?.entrustedList),
            },
            ...['normal_plan', 'track_plan', 'profit_loss'].map((planType) => ({
              step: `plan_${planType}`,
              path: '/api/v2/mix/order/orders-plan-pending',
              query: new URLSearchParams({ productType: BITGET_PRODUCT_TYPE, planType }).toString(),
              pick: (x) => (Array.isArray(x) ? x : x?.entrustedList),
            })),
          ];

      const settled = await Promise.allSettled(
        checks.map((c) => requestRaw({ method: 'GET', path: c.path, query: c.query }))
      );

      const hasMoreField = (obj) =>
        Boolean(
          obj &&
            typeof obj === 'object' &&
            !Array.isArray(obj) &&
            (obj.hasMore === true ||
              obj.hasNext === true ||
              obj.nextCursor ||
              obj.nextPageCursor ||
              (typeof obj.cursor === 'string' && obj.cursor.trim() !== '') ||
              (typeof obj.endId === 'string' && obj.endId.trim() !== '' && obj.endId !== '0') ||
              (typeof obj.idLessThan === 'string' && obj.idLessThan.trim() !== ''))
        );

      const stepResults = [];
      let failedStep = null;
      let failedEndpoint = null;
      let errorCode = null;
      let positions = 0;
      let orders = 0;
      let pendingPlans = 0;
      const incompleteSteps = [];

      for (let i = 0; i < checks.length; i++) {
        const c = checks[i];
        const r = settled[i];
        if (r.status === 'rejected') {
          const code = String(r.reason?.code || 'REQUEST_FAILED').replace(/[^A-Z0-9_-]/gi, '').slice(0, 40) || 'REQUEST_FAILED';
          if (!failedStep) {
            failedStep = c.step;
            failedEndpoint = c.path;
            errorCode = code;
          }
          stepResults.push({ step: c.step, endpoint: c.path, ok: false, errorCode: code });
          continue;
        }
        const raw = r.value;
        const list = c.pick(raw);
        if (!Array.isArray(list)) {
          if (!failedStep) {
            failedStep = c.step;
            failedEndpoint = c.path;
            errorCode = 'MALFORMED_RESPONSE';
          }
          stepResults.push({ step: c.step, endpoint: c.path, ok: false, errorCode: 'MALFORMED_RESPONSE' });
          continue;
        }
        const hasMore = hasMoreField(raw);
        if (hasMore) incompleteSteps.push(c.step);
        if (c.step === 'positions') positions = list.length;
        else if (c.step === 'open_orders') orders = list.length;
        else pendingPlans += list.length;
        stepResults.push({ step: c.step, endpoint: c.path, ok: true, count: list.length, hasMore });
      }

      if (failedStep) {
        return {
          verified: false,
          flat: false,
          apiVersion: ver,
          failedStep,
          endpoint: failedEndpoint,
          errorCode,
          incompleteSteps,
          stepResults,
          messageVi: `Không kiểm tra được bước ${failedStep} (${failedEndpoint}) · mã ${errorCode}. Đã chặn chuyển chế độ để an toàn.`,
          messageEn: `Failed flat-account check at ${failedStep} (${failedEndpoint}) · code ${errorCode}. Mode switch blocked for safety.`,
        };
      }

      if (incompleteSteps.length > 0) {
        return {
          verified: false,
          flat: false,
          apiVersion: ver,
          failedStep: 'pagination_incomplete',
          endpoint: null,
          errorCode: 'PAGINATION_INCOMPLETE',
          positions,
          orders,
          pendingPlans,
          incompleteSteps,
          stepResults,
          messageVi: `Danh sách Bitget Demo còn trang chưa đọc hết (${incompleteSteps.join(', ')}). Chưa thể xác minh tài khoản trống.`,
          messageEn: `Bitget Demo pagination incomplete for (${incompleteSteps.join(', ')}). Cannot verify flat account.`,
        };
      }

      const flat = positions === 0 && orders === 0 && pendingPlans === 0;
      return {
        verified: true,
        flat,
        apiVersion: ver,
        failedStep: null,
        endpoint: null,
        errorCode: null,
        positions,
        orders,
        pendingPlans,
        incompleteSteps: [],
        stepResults,
        messageVi: flat
          ? 'Đã xác minh tài khoản Bitget Demo không còn vị thế, lệnh chờ hoặc lệnh điều kiện.'
          : `Bitget Demo vẫn còn mở: ${positions} vị thế, ${orders} lệnh chờ, ${pendingPlans} lệnh điều kiện.`,
        messageEn: flat
          ? 'Verified Bitget Demo account has no open positions, pending orders, or trigger orders.'
          : `Bitget Demo still has exposure: ${positions} positions, ${orders} open orders, ${pendingPlans} trigger orders.`,
      };
    },

    async getOpenOrders({ symbol = null } = {}) {
      const ver = await ensureApiVersion();
      if (ver === 'v3-uta') {
        const params = new URLSearchParams({ category: BITGET_PRODUCT_TYPE });
        if (symbol) params.set('symbol', ensureSymbol(symbol));
        const data = await requestRaw({
          method: 'GET',
          path: '/api/v3/trade/unfilled-orders',
          query: params.toString(),
        });
        const list = Array.isArray(data?.list) ? data.list : Array.isArray(data) ? data : [];
        return list.map((o) => ({
          orderId: o.orderId || null,
          clientOid: o.clientOid || null,
          symbol: o.symbol,
          side: String(o.side).toLowerCase() === 'sell' ? 'sell' : 'buy',
          orderType: String(o.orderType || 'limit').toLowerCase(),
          qty: Number(o.qty ?? o.size ?? 0),
          filledQty: Number(o.cumExecQty ?? 0),
          price: Number(o.price ?? 0),
          reduceOnly: String(o.reduceOnly || '').toLowerCase() === 'yes' || o.reduceOnly === true,
          status: normalizeOrderStatus(o.orderStatus ?? o.state, Number(o.qty ?? 0), Number(o.cumExecQty ?? 0)),
          createdAt: Number(o.createdTime ?? o.cTime ?? nowFn()),
        }));
      }
      const params = new URLSearchParams({ productType: BITGET_PRODUCT_TYPE });
      if (symbol) params.set('symbol', ensureSymbol(symbol));
      const data = await requestRaw({
        method: 'GET',
        path: '/api/v2/mix/order/orders-pending',
        query: params.toString(),
      });
      const list = Array.isArray(data?.entrustedList) ? data.entrustedList : Array.isArray(data) ? data : [];
      return list.map((o) => ({
        orderId: o.orderId || null,
        clientOid: o.clientOid || null,
        symbol: o.symbol,
        side: String(o.side).toLowerCase() === 'sell' ? 'sell' : 'buy',
        orderType: String(o.orderType || 'limit').toLowerCase(),
        qty: Number(o.size ?? 0),
        filledQty: Number(o.baseVolume ?? 0),
        price: Number(o.price ?? 0),
        reduceOnly: String(o.reduceOnly || '').toLowerCase() === 'yes' || o.reduceOnly === true,
        status: normalizeOrderStatus(o.status ?? o.state, Number(o.size ?? 0), Number(o.baseVolume ?? 0)),
        createdAt: Number(o.cTime ?? nowFn()),
      }));
    },
    async getBalance() {
      const ver = await ensureApiVersion();
      if (ver === 'v3-uta') {
        const data = await requestRaw({ method: 'GET', path: '/api/v3/account/assets' });
        const assets = Array.isArray(data?.assets) ? data.assets : [];
        const usdt = assets.find((a) => String(a?.coin || '').toUpperCase() === 'USDT') || {};
        lastConnectedAt = nowFn();
        return {
          ok: true,
          mode,
          apiVersion: 'v3-uta',
          accountType: 'UTA',
          marginCoin: 'USDT',
          equity: Number(usdt.equity ?? data?.usdtEquity ?? data?.accountEquity ?? 0),
          accountEquityUsd: Number(data?.accountEquity ?? 0),
          effectiveEquity: Number(data?.effEquity ?? usdt.equity ?? 0),
          available: Number(usdt.available ?? 0),
          locked: Number(usdt.locked ?? 0),
          bonus: Number(usdt.bonus ?? 0),
          debt: Number(usdt.debt ?? 0),
          unrealizedPL: Number(data?.usdtUnrealisedPnl ?? data?.unrealisedPnl ?? 0),
          imr: Number(data?.imr ?? 0),
          mmr: Number(data?.mmr ?? 0),
        };
      }
      const params = new URLSearchParams({ productType: BITGET_PRODUCT_TYPE });
      const data = await requestRaw({
        method: 'GET',
        path: '/api/v2/mix/account/accounts',
        query: params.toString(),
      });
      const rows = Array.isArray(data) ? data : [];
      const usdt = rows.find((r) => String(r?.marginCoin).toUpperCase() === 'USDT') || rows[0] || {};
      lastConnectedAt = nowFn();
      return {
        ok: true,
        mode,
        apiVersion: 'v2-mix',
        accountType: 'CLASSIC',
        marginCoin: 'USDT',
        equity: Number(usdt.accountEquity ?? usdt.usdtEquity ?? 0),
        available: Number(usdt.available ?? 0),
        locked: Number(usdt.locked ?? 0),
        bonus: Number(usdt.bonus ?? 0),
        debt: 0,
        unrealizedPL: Number(usdt.unrealizedPL ?? 0),
      };
    },
    async getPositions({ symbol = null } = {}) {
      const ver = await ensureApiVersion();
      if (ver === 'v3-uta') {
        const params = new URLSearchParams({ category: BITGET_PRODUCT_TYPE });
        if (symbol) params.set('symbol', ensureSymbol(symbol));
        const data = await requestRaw({
          method: 'GET',
          path: '/api/v3/position/current-position',
          query: params.toString(),
        });
        const rows = Array.isArray(data?.list) ? data.list : Array.isArray(data) ? data : [];
        return rows
          .map((r) => {
            const rawSide = String(r.posSide ?? r.holdSide ?? r.side ?? '').toLowerCase();
            return {
              symbol: r.symbol,
              side: rawSide === 'short' || rawSide === 'sell' ? -1 : 1,
              qty: Number(r.total ?? r.qty ?? r.size ?? r.available ?? 0),
              entry: Number(r.avgPrice ?? r.openPriceAvg ?? r.averageOpenPrice ?? 0),
              margin: Number(r.positionBalance ?? r.marginSize ?? r.imr ?? 0),
              leverage: Number(r.leverage ?? 1),
              unrealizedPL: Number(r.unrealisedPnl ?? r.unrealizedPL ?? 0),
              marginMode: String(r.marginMode || 'isolated').toLowerCase() === 'crossed' ? 'cross' : 'isolated',
              stopLoss: Number(r.stopLoss ?? 0) || null,
              takeProfit: Number(r.takeProfit ?? 0) || null,
            };
          })
          .filter((p) => p.qty > 0);
      }
      const params = new URLSearchParams({ productType: BITGET_PRODUCT_TYPE, marginCoin: 'USDT' });
      if (symbol) params.set('symbol', ensureSymbol(symbol));
      const data = await requestRaw({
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
          marginMode: String(r.marginMode || 'isolated').toLowerCase() === 'crossed' ? 'cross' : 'isolated',
          stopLoss: Number(r.stopLoss ?? 0) || null,
          takeProfit: Number(r.takeProfit ?? 0) || null,
        }))
        .filter((p) => p.qty > 0);
    },
    async getFills({ symbol = null, limit = 50 } = {}) {
      const ver = await ensureApiVersion();
      if (ver === 'v3-uta') {
        const params = new URLSearchParams({
          category: BITGET_PRODUCT_TYPE,
          limit: String(Math.min(100, Math.max(1, limit))),
        });
        if (symbol) params.set('symbol', ensureSymbol(symbol));
        const data = await requestRaw({
          method: 'GET',
          path: '/api/v3/trade/fills',
          query: params.toString(),
        });
        const list = Array.isArray(data?.list) ? data.list : Array.isArray(data) ? data : [];
        return list.map((f) => ({
          tradeId: f.execId || f.tradeId || null,
          orderId: f.orderId || null,
          clientOid: f.clientOid || null,
          symbol: f.symbol,
          side: String(f.side).toLowerCase() === 'sell' ? -1 : 1,
          qty: Number(f.fillQty ?? f.execQty ?? f.baseVolume ?? f.size ?? 0),
          price: Number(f.fillPrice ?? f.execPrice ?? f.price ?? 0),
          fee: Number(f.fee ?? f.execFee ?? f.feeDetail?.[0]?.totalFee ?? 0),
          funding: Number(f.funding ?? 0),
          profit: Number(f.profit ?? f.execPnl ?? 0),
          ts: Number(f.createdTime ?? f.cTime ?? nowFn()),
        }));
      }
      const params = new URLSearchParams({ productType: BITGET_PRODUCT_TYPE, limit: String(Math.min(100, Math.max(1, limit))) });
      if (symbol) params.set('symbol', ensureSymbol(symbol));
      const data = await requestRaw({
        method: 'GET',
        path: '/api/v2/mix/order/fills',
        query: params.toString(),
      });
      const list = Array.isArray(data?.fillList) ? data.fillList : Array.isArray(data) ? data : [];
      return list.map((f) => ({
        tradeId: f.tradeId,
        orderId: f.orderId,
        clientOid: f.clientOid || null,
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
      return adapter.placeOrder({
        symbol,
        side: exitSide,
        orderType,
        qty,
        price,
        reduceOnly: true,
        clientOid: normalizeBitgetClientOid(clientOid, 'nclose'),
      });
    },
    async runDiagnostics({ symbol = 'ZECUSDT', now = nowFn() } = {}) {
      const sym = ensureSymbol(symbol);
      const configured = readBitgetCredentials(mode, env).configured;
      const checks = {
        credentials: { ok: configured, detail: configured ? 'env_configured' : 'missing_env_vars' },
        auth: { ok: false, accountType: null, apiVersion: null },
        balance: { ok: false, data: null },
        positions: { ok: false, count: 0, items: [] },
        openOrders: { ok: false, count: 0 },
        instrument: { ok: false, data: null },
        permissions: {
          readOnlyVerified: false,
          tradingReadAccess: false,
          withdrawalAllowed: false,
          transferAllowed: false,
          liveTradingEnabled: false,
        },
      };

      if (!configured) {
        return {
          ok: false,
          connected: false,
          mode,
          configured: false,
          accountType: null,
          apiVersion: requestedApiVersion,
          demoHeader: 'paptrading:1',
          checks,
          error: 'BITGET_DEMO_NOT_CONFIGURED',
          messageVi: 'Chưa cấu hình biến môi trường Bitget Demo (BITGET_DEMO_API_KEY / SECRET / PASSPHRASE).',
          messageEn: 'Bitget Demo environment variables are not configured.',
          checkedAt: now,
        };
      }

      try {
        const acct = await detectAccountType({ force: true });
        checks.auth = {
          ok: true,
          accountType: acct.accountType,
          apiVersion: acct.apiVersion,
          settings: acct.settings,
        };
      } catch (err) {
        checks.auth = { ok: false, error: err?.code || 'AUTH_FAILED', message: err?.message || 'Auth failed' };
        return {
          ok: false,
          connected: false,
          mode,
          configured: true,
          accountType: null,
          apiVersion: requestedApiVersion,
          demoHeader: 'paptrading:1',
          checks,
          error: err?.code || 'AUTH_FAILED',
          messageVi: `Không xác thực được Bitget Demo (${err?.code || 'AUTH_FAILED'}): ${err?.message || ''}`.trim(),
          messageEn: `Bitget Demo authentication failed (${err?.code || 'AUTH_FAILED'}): ${err?.message || ''}`.trim(),
          checkedAt: now,
        };
      }

      // Run strictly read-only probes in parallel after authentication succeeds.
      const [balRes, posRes, ordRes, instRes] = await Promise.allSettled([
        adapter.getBalance(),
        adapter.getPositions({ symbol: sym }),
        adapter.getOpenOrders({ symbol: sym }),
        adapter.getInstrument(sym),
      ]);

      if (balRes.status === 'fulfilled') {
        checks.balance = { ok: true, data: balRes.value };
      } else {
        checks.balance = { ok: false, error: balRes.reason?.code || 'BALANCE_FAILED', message: balRes.reason?.message };
      }
      if (posRes.status === 'fulfilled') {
        checks.positions = { ok: true, count: posRes.value.length, items: posRes.value };
      } else {
        checks.positions = { ok: false, count: 0, items: [], error: posRes.reason?.code || 'POSITIONS_FAILED', message: posRes.reason?.message };
      }
      if (ordRes.status === 'fulfilled') {
        checks.openOrders = { ok: true, count: ordRes.value.length };
      } else {
        checks.openOrders = { ok: false, count: 0, error: ordRes.reason?.code || 'ORDERS_FAILED', message: ordRes.reason?.message };
      }
      if (instRes.status === 'fulfilled') {
        checks.instrument = { ok: true, data: instRes.value };
      } else {
        checks.instrument = { ok: false, error: instRes.reason?.code || 'INSTRUMENT_FAILED', message: instRes.reason?.message };
      }

      const tradingReadAccess = checks.balance.ok && checks.positions.ok && checks.openOrders.ok;
      checks.permissions = {
        readOnlyVerified: true,
        tradingReadAccess,
        withdrawalAllowed: false,
        transferAllowed: false,
        liveTradingEnabled: false,
      };

      const fullyOk = checks.auth.ok && tradingReadAccess && checks.instrument.ok;
      return {
        ok: fullyOk,
        connected: checks.auth.ok && checks.balance.ok,
        mode,
        configured: true,
        accountType: checks.auth.accountType,
        apiVersion: checks.auth.apiVersion,
        demoHeader: 'paptrading:1',
        checks,
        messageVi: fullyOk
          ? `Đã xác thực Bitget Demo (${checks.auth.accountType} · ${checks.auth.apiVersion}) — Equity: ${Number(checks.balance.data?.equity ?? 0).toFixed(2)} USDT.`
          : `Đã kết nối xác thực nhưng một số kiểm tra chỉ đọc chưa hoàn tất (${checks.auth.accountType}).`,
        messageEn: fullyOk
          ? `Authenticated to Bitget Demo (${checks.auth.accountType} · ${checks.auth.apiVersion}) — Equity: ${Number(checks.balance.data?.equity ?? 0).toFixed(2)} USDT.`
          : `Authenticated, but some read-only diagnostics returned errors (${checks.auth.accountType}).`,
        checkedAt: now,
      };
    },
  };

  return adapter;
}


// Read-only capability inventory. Never uses Paper balances and never places or cancels an order.
export async function readDemoOverview(adapter, now = Date.now()) {
  const result = {
    ok: false, mode: 'bitget-demo', configured: adapter.isConfigured(), authenticated: false,
    accountType: null, apiVersion: null, balance: null, balanceStatus: 'unknown',
    symbols: ALLOWED_SYMBOLS.map(symbol => ({ symbol, status: 'unknown' })),
    checkedAt: now, paperOnly: true, liveTradingEnabled: false,
  };
  if (!result.configured) { result.error = 'BITGET_DEMO_NOT_CONFIGURED'; return result; }
  try {
    const account = await adapter.detectAccountType({ force: true });
    result.authenticated = true;
    result.accountType = account.accountType;
    result.apiVersion = account.apiVersion;
  } catch {
    result.error = 'DEMO_AUTH_CHECK_FAILED';
    return result;
  }
  const [bal, ...instruments] = await Promise.allSettled([
    adapter.getBalance(), ...ALLOWED_SYMBOLS.map(symbol => adapter.getInstrument(symbol)),
  ]);
  if (bal.status === 'fulfilled') {
    const data = bal.value;
    if (data?.mode === 'bitget-demo' && Number.isFinite(data.equity) && Number.isFinite(data.available)) {
      result.balance = { equity: data.equity, available: data.available };
      result.balanceStatus = data.available > 0 ? 'available' : 'zero_or_unavailable';
    }
  }
  result.symbols = instruments.map((entry, i) => {
    const symbol = ALLOWED_SYMBOLS[i];
    if (entry.status === 'fulfilled' && entry.value?.symbol === symbol) {
      const item = entry.value;
      return { symbol, status: String(item.symbolStatus || '').toLowerCase() === 'normal' ? 'supported' : 'not_trading',
        minQty: item.minTradeNum, minAmount: item.minTradeAmount, quantityPrecision: item.tradeNumScale, pricePrecision: item.priceScale };
    }
    return { symbol, status: entry.status === 'rejected' && entry.reason?.code === 'DEMO_SYMBOL_UNAVAILABLE' ? 'unsupported' : 'unknown' };
  });
  result.ok = result.balance !== null && result.symbols.every(item => item.status !== 'unknown');
  return result;
}

export function createPaperAdapter() {
  return {
    mode: 'paper',
    isLive: false,
    isConfigured() {
      return true;
    },
    getApiVersion() {
      return 'paper';
    },
    getStatus() {
      return {
        mode: 'paper',
        configured: true,
        apiVersion: 'paper',
        accountType: 'PAPER',
        demoHeader: null,
        withdrawalAllowed: false,
        liveTradingEnabled: false,
        paperOnly: true,
      };
    },
    async getInstrument(symbol) {
      const sym = ensureSymbol(symbol);
      return {
        ok: true,
        apiVersion: 'paper',
        symbol: sym,
        baseCoin: sym.replace(/USDT$/, ''),
        quoteCoin: 'USDT',
        symbolStatus: 'normal',
        minTradeNum: 0.01,
        maxTradeNum: 10000,
        tradeNumScale: 4,
        priceScale: 4,
        minTradeAmount: 5,
        minLeverage: 1,
        maxLeverage: 30,
        fundingInterval: 8,
      };
    },
    async placeOrder({ symbol, side, orderType = 'market', qty, price = null, reduceOnly = false, clientOid = null }) {
      const sym = ensureSymbol(symbol);
      return {
        ok: true,
        mode: 'paper',
        orderId: `paper_${normalizeBitgetClientOid(null, 'ord')}`,
        clientOid: normalizeBitgetClientOid(clientOid, 'paper'),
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
    async getOpenOrders() {
      return [];
    },
    async getBalance(localState = null) {
      return {
        ok: true,
        mode: 'paper',
        accountType: 'PAPER',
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
        clientOid: normalizeBitgetClientOid(clientOid, 'pclose'),
      });
    },
    async runDiagnostics({ symbol = 'ZECUSDT', now = Date.now() } = {}) {
      return {
        ok: true,
        connected: false,
        mode: 'paper',
        configured: true,
        accountType: 'PAPER',
        apiVersion: 'paper',
        demoHeader: null,
        checks: {
          credentials: { ok: true, detail: 'not_required_for_paper' },
          auth: { ok: false, accountType: 'PAPER', apiVersion: 'paper', reason: 'paper_mode_local_only' },
          balance: { ok: true, data: null },
          positions: { ok: true, count: 0, items: [] },
          openOrders: { ok: true, count: 0 },
          instrument: { ok: true, data: await this.getInstrument(symbol) },
          permissions: { readOnlyVerified: true, tradingReadAccess: false, withdrawalAllowed: false, transferAllowed: false, liveTradingEnabled: false },
        },
        messageVi: 'Đang chạy chế độ PAPER cục bộ (chưa kết nối sàn Bitget Demo).',
        messageEn: 'Running local PAPER simulation (not connected to Bitget Demo).',
        checkedAt: now,
      };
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
    getApiVersion() {
      return 'live-locked';
    },
    getStatus() {
      return {
        mode: 'live',
        configured: false,
        locked: true,
        accountType: 'LIVE_LOCKED',
        withdrawalAllowed: false,
        liveTradingEnabled: false,
        paperOnly: true,
      };
    },
    getInstrument: async () => deny(),
    placeOrder: async () => deny(),
    cancelOrder: async () => deny(),
    getOrderDetail: async () => deny(),
    getOpenOrders: async () => deny(),
    getBalance: async () => deny(),
    getPositions: async () => deny(),
    getFills: async () => deny(),
    closePosition: async () => deny(),
    runDiagnostics: async () => deny(),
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

export async function reconcileExchangeState({
  adapter,
  workspaceState,
  symbol = null,
  now = Date.now(),
  readOnlyPreview = true,
}) {
  const targetSymbol = symbol || workspaceState?.pair || 'ZECUSDT';
  const paperBalance = {
    initialBase: Number(workspaceState?.base ?? 100),
    cloudBalance: Number(workspaceState?.cash ?? 100),
    mode: 'paper',
  };

  const allLocalPositions = Object.entries(workspaceState?.positions || {})
    .filter(([, p]) => Boolean(p))
    .map(([source, p]) => ({
      source,
      symbol: workspaceState?.pair || targetSymbol,
      side: p.side,
      qty: Number(p.qty || 0),
      entry: Number(p.entry || 0),
      margin: Number(p.margin || 0),
      executionMode: p.execution?.mode || 'paper',
      exchangeOrderId: p.execution?.orderId || null,
      clientOid: p.execution?.clientOid || null,
    }));

  // Strict account separation: simulated paper positions are NEVER migrated or compared as Demo orders.
  const localDemoPositions = allLocalPositions.filter((p) => p.executionMode === 'bitget-demo');
  const paperOnlyPositions = allLocalPositions.filter((p) => p.executionMode !== 'bitget-demo');

  if (!adapter || adapter.mode === 'paper') {
    return {
      ok: true,
      mode: 'paper',
      readOnlyPreview: Boolean(readOnlyPreview),
      autoApplied: false,
      synced: true,
      mismatches: [],
      orphanPositions: [],
      paperOnlyPositions,
      duplicateOrders: [],
      openOrders: [],
      fillsSummary: { count: 0, totalFees: 0, totalFunding: 0, realizedPnl: 0 },
      localPositions: allLocalPositions,
      exchangePositions: [],
      paperBalance,
      exchangeBalance: null,
      suggestedActions: [],
      messageVi: `Chế độ PAPER tách biệt hoàn toàn. Vốn ban đầu: ${paperBalance.initialBase.toFixed(2)} USDT · Số dư Cloud: ${paperBalance.cloudBalance.toFixed(2)} USDT (${paperOnlyPositions.length} vị thế mô phỏng).`,
      messageEn: `PAPER mode strictly isolated. Initial capital: ${paperBalance.initialBase.toFixed(2)} USDT · Cloud balance: ${paperBalance.cloudBalance.toFixed(2)} USDT (${paperOnlyPositions.length} simulated position(s)).`,
      checkedAt: now,
    };
  }

  const [exchangeBalance, exchangePositions, openOrders, fills] = await Promise.all([
    adapter.getBalance(),
    adapter.getPositions({ symbol: targetSymbol }),
    typeof adapter.getOpenOrders === 'function' ? adapter.getOpenOrders({ symbol: targetSymbol }) : Promise.resolve([]),
    typeof adapter.getFills === 'function' ? adapter.getFills({ symbol: targetSymbol, limit: 50 }) : Promise.resolve([]),
  ]);

  const mismatches = [];
  const orphanPositions = [];
  const localBySide = new Map();
  for (const lp of localDemoPositions) {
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
      if (lq === 0 && eq > 0) {
        orphanPositions.push({
          key: k,
          exchangeQty: eq,
          reason: 'ORPHAN_ON_EXCHANGE',
        });
      }
    }
  }

  // Detect duplicate open orders by clientOid OR identical (symbol, side, orderType, qty, price, reduceOnly).
  const duplicateOrders = [];
  const seenOid = new Map();
  const seenFingerprint = new Map();
  for (const ord of openOrders) {
    if (ord.clientOid) {
      if (seenOid.has(ord.clientOid)) {
        duplicateOrders.push({ reason: 'DUPLICATE_CLIENT_OID', key: ord.clientOid, orderIds: [seenOid.get(ord.clientOid), ord.orderId] });
      } else {
        seenOid.set(ord.clientOid, ord.orderId);
      }
    }
    const fp = `${ord.symbol}|${ord.side}|${ord.orderType}|${Number(ord.qty || 0).toFixed(6)}|${Number(ord.price || 0).toFixed(6)}|${ord.reduceOnly ? 1 : 0}`;
    if (seenFingerprint.has(fp)) {
      duplicateOrders.push({ reason: 'DUPLICATE_ORDER_PARAMS', key: fp, orderIds: [seenFingerprint.get(fp), ord.orderId] });
    } else {
      seenFingerprint.set(fp, ord.orderId);
    }
  }

  const fillsSummary = fills.reduce(
    (acc, f) => {
      acc.count += 1;
      acc.totalFees += Number(f.fee || 0);
      acc.totalFunding += Number(f.funding || 0);
      acc.realizedPnl += Number(f.profit || 0);
      return acc;
    },
    { count: 0, totalFees: 0, totalFunding: 0, realizedPnl: 0 }
  );
  fillsSummary.totalFees = Number(fillsSummary.totalFees.toFixed(6));
  fillsSummary.totalFunding = Number(fillsSummary.totalFunding.toFixed(6));
  fillsSummary.realizedPnl = Number(fillsSummary.realizedPnl.toFixed(6));

  const suggestedActions = [];
  if (orphanPositions.length > 0) {
    suggestedActions.push({
      code: 'REVIEW_ORPHAN_POSITIONS',
      messageVi: `Phát hiện ${orphanPositions.length} vị thế mồ côi trên Bitget Demo. Kiểm tra và đóng thủ công (reduce-only) nếu không chủ đích.`,
      messageEn: `Detected ${orphanPositions.length} orphan position(s) on Bitget Demo. Review and close reduce-only if unintended.`,
    });
  }
  if (duplicateOrders.length > 0) {
    suggestedActions.push({
      code: 'REVIEW_DUPLICATE_ORDERS',
      messageVi: `Phát hiện ${duplicateOrders.length} nhóm lệnh chờ nghi trùng trên Bitget Demo. Hủy bớt lệnh dư trước khi mở thêm.`,
      messageEn: `Detected ${duplicateOrders.length} potentially duplicate open order(s) on Bitget Demo. Cancel extras before placing new orders.`,
    });
  }
  if (paperOnlyPositions.length > 0) {
    suggestedActions.push({
      code: 'PAPER_POSITIONS_ISOLATED',
      messageVi: `Giữ nguyên ${paperOnlyPositions.length} vị thế PAPER cục bộ — hệ thống tuyệt đối KHÔNG tự chuyển sang lệnh Bitget Demo.`,
      messageEn: `Preserved ${paperOnlyPositions.length} local PAPER position(s) — never auto-migrated into Bitget Demo orders.`,
    });
  }

  const synced = mismatches.length === 0 && duplicateOrders.length === 0;
  return {
    ok: true,
    mode: adapter.mode,
    apiVersion: adapter.getApiVersion ? adapter.getApiVersion() : null,
    readOnlyPreview: Boolean(readOnlyPreview),
    autoApplied: false,
    synced,
    mismatches,
    orphanPositions,
    paperOnlyPositions,
    duplicateOrders,
    openOrders,
    fillsSummary,
    localPositions: localDemoPositions,
    exchangePositions,
    paperBalance,
    exchangeBalance,
    suggestedActions,
    messageVi: synced
      ? `Đối soát Bitget Demo khớp (${exchangePositions.length} vị thế, ${openOrders.length} lệnh chờ). Số dư PAPER giữ tách biệt.`
      : `Phát hiện lệch đối soát Bitget Demo: ${mismatches.length} lệch khối lượng, ${orphanPositions.length} vị thế mồ côi, ${duplicateOrders.length} lệnh nghi trùng (chỉ xem trước, chưa tự sửa).`,
    messageEn: synced
      ? `Bitget Demo reconciliation matched (${exchangePositions.length} position(s), ${openOrders.length} open order(s)). PAPER balance remains isolated.`
      : `Bitget Demo mismatches found: ${mismatches.length} qty mismatch(es), ${orphanPositions.length} orphan position(s), ${duplicateOrders.length} duplicate order(s) (read-only preview only).`,
    checkedAt: now,
  };
}
