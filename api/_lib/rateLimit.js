const BUCKETS = new Map();
const MAX_BUCKETS = 5000;

export function getClientIp(req) {
  const fwd = req?.headers?.['x-forwarded-for'] || req?.headers?.['X-Forwarded-For'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  const realIp = req?.headers?.['x-real-ip'] || req?.headers?.['X-Real-Ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim().slice(0, 64);
  }
  const sock = req?.socket?.remoteAddress || req?.connection?.remoteAddress;
  return typeof sock === 'string' && sock.trim() ? sock.trim().slice(0, 64) : 'unknown';
}

function pruneBuckets(now, maxWindowMs) {
  if (BUCKETS.size < MAX_BUCKETS) return;
  for (const [k, entry] of BUCKETS.entries()) {
    if (!entry || now - entry.lastAt > maxWindowMs) {
      BUCKETS.delete(k);
    }
  }
  if (BUCKETS.size >= MAX_BUCKETS) {
    const firstKey = BUCKETS.keys().next().value;
    if (firstKey !== undefined) BUCKETS.delete(firstKey);
  }
}

export function checkRateLimit(key, { max = 10, windowMs = 60_000, now = Date.now(), store = BUCKETS } = {}) {
  const safeKey = String(key || 'global').slice(0, 160);
  const safeMax = Math.max(1, Number(max) || 10);
  const safeWindow = Math.max(1000, Number(windowMs) || 60_000);
  const cutoff = now - safeWindow;

  if (store === BUCKETS) pruneBuckets(now, safeWindow * 2);

  let entry = store.get(safeKey);
  if (!entry) {
    entry = { hits: [], lastAt: now };
    store.set(safeKey, entry);
  }

  entry.hits = entry.hits.filter((ts) => ts > cutoff);
  entry.lastAt = now;

  if (entry.hits.length >= safeMax) {
    const oldest = entry.hits[0];
    const retryAfterMs = Math.max(1000, oldest + safeWindow - now);
    return {
      ok: false,
      remaining: 0,
      limit: safeMax,
      retryAfterMs,
      retryAfterSec: Math.ceil(retryAfterMs / 1000),
    };
  }

  entry.hits.push(now);
  return {
    ok: true,
    remaining: Math.max(0, safeMax - entry.hits.length),
    limit: safeMax,
    retryAfterMs: 0,
    retryAfterSec: 0,
  };
}

export function createRateLimiter(defaultOpts = {}) {
  const localStore = new Map();
  return {
    check(req, action, opts = {}) {
      const ip = getClientIp(req);
      const key = `${String(action || 'default')}:${ip}`;
      return checkRateLimit(key, { ...defaultOpts, ...opts, store: localStore });
    },
    reset() {
      localStore.clear();
    },
  };
}

export function resetGlobalRateLimits() {
  BUCKETS.clear();
}

export async function checkDistributedRateLimit(
  storage,
  req,
  action,
  { max = 10, windowMs = 60_000, now = Date.now(), fallbackLimiter = null } = {}
) {
  const ip = getClientIp(req);
  const key = `${String(action || 'default')}:${ip}`.slice(0, 160);
  if (storage && typeof storage.consumeRateLimit === 'function') {
    try {
      return await storage.consumeRateLimit({ key, max, windowMs, now });
    } catch (err) {
      const pgCode = typeof err?.code === 'string' ? err.code : '';
      // Keep brute-force protection active via in-memory fallback when Neon table/query fails (e.g., 42P01).
      console.warn('[NEXO RATE_LIMIT_FALLBACK]', {
        action: String(action || 'default').slice(0, 40),
        pgCode: /^[A-Z0-9]{2,16}$/i.test(pgCode) ? pgCode : 'DB_ERROR',
      });
      const fallback =
        fallbackLimiter && typeof fallbackLimiter.check === 'function'
          ? fallbackLimiter.check(req, action, { max, windowMs, now })
          : checkRateLimit(key, { max, windowMs, now });
      return {
        ...fallback,
        distributed: false,
        degraded: true,
        fallbackReason: /^[A-Z0-9]{2,16}$/i.test(pgCode) ? pgCode : 'DB_ERROR',
      };
    }
  }
  if (fallbackLimiter && typeof fallbackLimiter.check === 'function') {
    return fallbackLimiter.check(req, action, { max, windowMs, now });
  }
  return checkRateLimit(key, { max, windowMs, now });
}
