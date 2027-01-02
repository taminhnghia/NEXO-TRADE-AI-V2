import {
  authenticateRequest,
  buildAuthStatusPayload,
  clearSessionCookie,
  createSessionToken,
  getEnvPasscode,
  hashPassword,
  isValidEmail,
  normalizeEmail,
  parseDeviceLabel,
  setSessionCookie,
  verifyCookieCsrf,
  verifyEnvPasscode,
  verifyPassword,
} from './_lib/auth.js';
import { getAction, makeCorrelationId, parseApiPath, readJsonBody, sendJson } from './_lib/http.js';
import { checkDistributedRateLimit, createRateLimiter } from './_lib/rateLimit.js';
import { getRuntime } from './_lib/runtime.js';

function classifyAuthError(err) {
  const rawCode = typeof err?.code === 'string' ? err.code : '';
  const status = Number(err?.status);
  if (rawCode === 'DATABASE_UNAVAILABLE' || status === 503) {
    return { status: 503, error: 'DATABASE_UNAVAILABLE', message: 'Không kết nối được Neon PostgreSQL.' };
  }
  if (rawCode === '42P01') {
    return { status: 503, error: 'DB_SCHEMA_MISSING', message: 'Thiếu bảng dữ liệu xác thực trên Neon (kiểm tra migration 002–004).' };
  }
  if (rawCode === '42501') {
    return { status: 503, error: 'DB_PERMISSION_DENIED', message: 'Tài khoản Neon thiếu quyền truy cập bảng xác thực.' };
  }
  if (rawCode === '23505') {
    return { status: 409, error: 'SESSION_CONFLICT', message: 'Xung đột phiên đăng nhập, vui lòng thử lại.' };
  }
  if (rawCode === '22P02' || rawCode === '23502' || rawCode === '23514') {
    return { status: 500, error: 'DB_CONSTRAINT_ERROR', message: 'Lỗi định dạng dữ liệu xác thực phía database.' };
  }
  if (rawCode === 'ECONNREFUSED' || rawCode === 'ETIMEDOUT' || rawCode === 'ENOTFOUND' || /fetch failed|timeout/i.test(String(err?.message || ''))) {
    return { status: 503, error: 'DATABASE_UNAVAILABLE', message: 'Mất kết nối hoặc quá thời gian chờ Neon PostgreSQL.' };
  }
  return { status: 500, error: 'AUTH_INTERNAL_ERROR', message: 'Lỗi xử lý xác thực phía máy chủ.' };
}

function logAuthError(correlationId, stage, err, level = 'error') {
  const pgCode = typeof err?.code === 'string' && /^[A-Z0-9_]{2,32}$/i.test(err.code) ? err.code : null;
  const errName = typeof err?.name === 'string' ? err.name.slice(0, 40) : 'Error';
  // Never log passwords, tokens, cookies, passcodes, or raw DATABASE_URL.
  const entry = { correlationId, stage, errName, ...(pgCode ? { pgCode } : {}) };
  if (level === 'warn') console.warn('[NEXO AUTH WARN]', entry);
  else console.error('[NEXO AUTH ERROR]', entry);
}

function sessionSummary(session) {
  if (!session) return null;
  return {
    sessionId: session.sessionId,
    email: session.email,
    deviceLabel: session.deviceLabel,
    createdAt: session.createdAt,
    lastVerifiedLoginAt: session.lastVerifiedLoginAt,
    lastSeenAt: session.lastSeenAt,
    revokedAt: session.revokedAt ?? null,
  };
}

export function createAuthHandler(deps = {}) {
  const rateLimiter = deps.rateLimiter || createRateLimiter();
  return async function handler(req, res) {
    const correlationId = makeCorrelationId();
    let stage = 'init';
    if (res && typeof res.setHeader === 'function' && !res.headersSent) {
      res.setHeader('X-Nexo-Request-Id', correlationId);
    }

    try {
      const { storage } = deps.storage ? deps : getRuntime();
      try {
        await storage.init();
      } catch (err) {
        logAuthError(correlationId, 'init', err);
        return sendJson(res, 503, {
          ok: false,
          error: 'DATABASE_UNAVAILABLE',
          message: 'Không kết nối được Neon PostgreSQL.',
          correlationId,
          stage: 'init',
        });
      }

      stage = 'parse_body';
      const action = req._nexoAction || getAction(req, req.method === 'DELETE' ? 'revoke' : 'status');
      const body = await readJsonBody(req);
      if (req._nexoPayloadTooLarge) {
        return sendJson(res, 413, {
          ok: false,
          error: 'PAYLOAD_TOO_LARGE',
          message: 'Payload vượt quá giới hạn 4MB.',
          correlationId,
        });
      }
      if (req._nexoInvalidJson && req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 400, {
          ok: false,
          error: 'INVALID_JSON',
          message: 'Dữ liệu JSON gửi lên không hợp lệ.',
          correlationId,
        });
      }
      const now = deps.now ? deps.now() : Date.now();
      const storageInfo = storage.getInfo();
      if (storageInfo.backend === 'neon-postgres' && !storageInfo.connected) {
        return sendJson(res, 503, {
          ok: false,
          error: 'DATABASE_UNAVAILABLE',
          message: storageInfo.warning || 'Không kết nối được Neon PostgreSQL.',
          storageBackend: storageInfo.backend,
          storageConnected: false,
          correlationId,
          stage: 'db_health',
        });
      }

      // GET /api/auth?action=status|sessions
      if (req.method === 'GET') {
        stage = 'status';
        const authConfig = await storage.getAuthConfig();
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        const payload = buildAuthStatusPayload({
          authConfig,
          session: authCheck.ok ? authCheck.session : null,
          storageInfo,
          runtimeMode: storageInfo.runtimeMode,
          now,
        });
        payload.sessions = authCheck.ok
          ? await storage.listSessions(true).catch((err) => {
              logAuthError(correlationId, 'list_sessions', err, 'warn');
              return [];
            })
          : [];
        return sendJson(res, 200, payload);
      }

      // POST /api/auth?action=setup
      if (req.method === 'POST' && action === 'setup') {
        stage = 'rate_limit_setup';
        const rl = await checkDistributedRateLimit(storage, req, 'auth:setup', {
          max: 5,
          windowMs: 10 * 60_000,
          now,
          fallbackLimiter: rateLimiter,
        });
        if (!rl.ok) {
          res.setHeader('Retry-After', String(rl.retryAfterSec));
          return sendJson(res, 429, {
            ok: false,
            error: 'RATE_LIMITED',
            message: `Quá nhiều yêu cầu thiết lập. Vui lòng thử lại sau ${rl.retryAfterSec} giây.`,
            retryAfterSec: rl.retryAfterSec,
            correlationId,
          });
        }
        stage = 'setup_validate';
        if (getEnvPasscode()) {
          return sendJson(res, 403, {
            ok: false,
            error: 'SETUP_LOCKED_BY_ENV',
            message: 'Biến môi trường ADMIN_PASSCODE đang được cấu hình. Hãy đăng nhập trực tiếp bằng passcode máy chủ.',
            correlationId,
          });
        }
        const existing = await storage.getAuthConfig();
        if (existing) {
          return sendJson(res, 409, {
            ok: false,
            error: 'ALREADY_CLAIMED',
            message: 'Tài khoản quản trị đã được thiết lập trước đó. Vui lòng đăng nhập.',
            correlationId,
          });
        }
        const email = normalizeEmail(typeof body.email === 'string' ? body.email : '');
        const password = typeof body.password === 'string' ? body.password : '';
        if (!isValidEmail(email)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_EMAIL', message: 'Email không hợp lệ.', correlationId });
        }
        if (password.length < 8 || password.length > 128) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_PASSWORD', message: 'Mật khẩu cần tối thiểu 8 ký tự.', correlationId });
        }
        stage = 'setup_claim';
        const { hash, salt } = hashPassword(password);
        const claimed = await storage.claimAuthConfig({ email, passwordHash: hash, salt, claimedAt: now });
        if (!claimed.ok) {
          return sendJson(res, 409, { ok: false, error: 'ALREADY_CLAIMED', message: 'Tài khoản đã được thiết lập trên thiết bị khác.', correlationId });
        }
        stage = 'create_session';
        const { token, tokenHash, sessionId } = createSessionToken();
        const deviceLabel = parseDeviceLabel(req);
        const session = await storage.createSession({ tokenHash, sessionId, email, deviceLabel, now });
        stage = 'set_cookie';
        setSessionCookie(res, req, token);
        stage = 'append_log';
        await storage.appendLog('AUTH', 'Thiết lập tài khoản bảo mật V10.0.0', `${email} · ${deviceLabel}`, 'good', now).catch((err) => {
          logAuthError(correlationId, 'append_log_setup', err, 'warn');
        });
        stage = 'list_sessions';
        const sessions = await storage.listSessions(true).catch((err) => {
          logAuthError(correlationId, 'list_sessions_setup', err, 'warn');
          return session ? [sessionSummary(session)] : [];
        });
        stage = 'response';
        return sendJson(res, 201, {
          ok: true,
          token,
          correlationId,
          ...buildAuthStatusPayload({
            authConfig: claimed.config,
            session,
            storageInfo,
            runtimeMode: storageInfo.runtimeMode,
            now,
          }),
          sessions,
        });
      }

      // POST /api/auth?action=login
      if (req.method === 'POST' && action === 'login') {
        stage = 'rate_limit_login';
        const rl = await checkDistributedRateLimit(storage, req, 'auth:login', {
          max: 8,
          windowMs: 5 * 60_000,
          now,
          fallbackLimiter: rateLimiter,
        });
        if (!rl.ok) {
          res.setHeader('Retry-After', String(rl.retryAfterSec));
          return sendJson(res, 429, {
            ok: false,
            error: 'RATE_LIMITED',
            message: `Quá nhiều lần thử đăng nhập. Vui lòng chờ ${rl.retryAfterSec} giây.`,
            retryAfterSec: rl.retryAfterSec,
            correlationId,
          });
        }
        stage = 'validate_input';
        const rawEmail = typeof body.email === 'string' ? body.email : '';
        const email = normalizeEmail(rawEmail || 'owner@local');
        const password = typeof body.password === 'string' ? body.password : '';
        if (!password) {
          return sendJson(res, 400, { ok: false, error: 'MISSING_PASSWORD', message: 'Vui lòng nhập mật khẩu hoặc passcode.', correlationId });
        }

        stage = 'load_config';
        const authConfig = await storage.getAuthConfig();
        const hasEnv = !!getEnvPasscode();
        if (!hasEnv && !authConfig) {
          return sendJson(res, 409, {
            ok: false,
            error: 'SETUP_REQUIRED',
            message: 'Chưa có mật khẩu quản trị. Hãy hoàn tất thiết lập lần đầu.',
            correlationId,
          });
        }

        // ADMIN_PASSCODE env var always overrides any claimed fallback hash.
        stage = 'verify_credentials';
        let verified = false;
        let resolvedEmail = email;
        if (hasEnv) {
          verified = verifyEnvPasscode(password);
          resolvedEmail = isValidEmail(email) ? email : authConfig?.email || 'admin@nexotrade.local';
        } else if (authConfig) {
          const emailMatch = !rawEmail.trim() || email === normalizeEmail(authConfig.email);
          verified = emailMatch && verifyPassword(password, authConfig.passwordHash, authConfig.salt);
          resolvedEmail = authConfig.email;
        }

        if (!verified) {
          await storage.appendLog('AUTH', 'Đăng nhập thất bại', `${resolvedEmail.slice(0, 80)}`, 'bad', now).catch((err) => {
            logAuthError(correlationId, 'append_log_login_fail', err, 'warn');
          });
          return sendJson(res, 401, {
            ok: false,
            error: 'INVALID_CREDENTIALS',
            message: 'Email hoặc mật khẩu không chính xác.',
            correlationId,
          });
        }

        stage = 'create_session';
        const { token, tokenHash, sessionId } = createSessionToken();
        const deviceLabel = parseDeviceLabel(req);
        const session = await storage.createSession({ tokenHash, sessionId, email: resolvedEmail, deviceLabel, now });
        stage = 'set_cookie';
        setSessionCookie(res, req, token);
        stage = 'append_log';
        await storage.appendLog('AUTH', 'Đăng nhập xác thực 48h mới', `${resolvedEmail} · ${deviceLabel}`, 'good', now).catch((err) => {
          logAuthError(correlationId, 'append_log_login_ok', err, 'warn');
        });
        stage = 'list_sessions';
        const sessions = await storage.listSessions(true).catch((err) => {
          logAuthError(correlationId, 'list_sessions_login', err, 'warn');
          return session ? [sessionSummary(session)] : [];
        });
        stage = 'response';
        return sendJson(res, 200, {
          ok: true,
          token,
          correlationId,
          ...(rl.degraded ? { rateLimitMode: 'instance-fallback' } : {}),
          ...buildAuthStatusPayload({
            authConfig,
            session,
            storageInfo,
            runtimeMode: storageInfo.runtimeMode,
            now,
          }),
          sessions,
        });
      }

      // POST /api/auth?action=logout
      if (req.method === 'POST' && action === 'logout') {
        stage = 'logout';
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (authCheck.ok) {
          await storage.revokeSessionByTokenHash(authCheck.tokenHash, now);
          await storage.appendLog('AUTH', 'Đăng xuất phiên', authCheck.session.deviceLabel, 'info', now).catch((err) => {
            logAuthError(correlationId, 'append_log_logout', err, 'warn');
          });
        } else if (authCheck.via === 'cookie' && !verifyCookieCsrf(req)) {
          return sendJson(res, 403, { ok: false, error: 'CSRF_BLOCKED', message: 'Yêu cầu không hợp lệ.', correlationId });
        }
        clearSessionCookie(res, req);
        return sendJson(res, 200, { ok: true, authenticated: false, correlationId });
      }

      // DELETE /api/auth?sessionId=... OR POST /api/auth?action=revoke
      if (req.method === 'DELETE' || (req.method === 'POST' && action === 'revoke')) {
        stage = 'revoke';
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, { ...authCheck, correlationId });
        const pathSessionId = req.url ? parseApiPath(req.url).sessionId : null;
        const targetId = String(req.params?.sessionId || req.query?.sessionId || pathSessionId || body.sessionId || '').trim();
        if (!targetId) {
          return sendJson(res, 400, { ok: false, error: 'MISSING_SESSION_ID', message: 'Thiếu mã phiên cần thu hồi.', correlationId });
        }
        const revoked = await storage.revokeSessionById(targetId, now);
        if (!revoked) {
          return sendJson(res, 404, { ok: false, error: 'SESSION_NOT_FOUND', message: 'Không tìm thấy phiên đang hoạt động.', correlationId });
        }
        await storage.appendLog('AUTH', 'Thu hồi phiên thiết bị', targetId.slice(0, 8), 'info', now).catch((err) => {
          logAuthError(correlationId, 'append_log_revoke', err, 'warn');
        });
        // If the revoked session held the BOT lock, stop/release the lock safely.
        const bot = await storage.getBotLock();
        if (bot.ownerSessionId === targetId && bot.state === 'RUNNING') {
          await storage.applyBotAction({
            action: 'PAUSE',
            sessionId: authCheck.session.sessionId,
            deviceLabel: authCheck.session.deviceLabel,
            force: true,
            now,
          });
        }
        const sessions = await storage.listSessions(true).catch(() => []);
        return sendJson(res, 200, { ok: true, revokedSessionId: targetId, sessions, correlationId });
      }

      res.setHeader('Allow', 'GET, POST, DELETE');
      return sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Phương thức không được hỗ trợ.', correlationId });
    } catch (err) {
      logAuthError(correlationId, stage, err);
      const classified = classifyAuthError(err);
      return sendJson(res, classified.status, {
        ok: false,
        error: classified.error,
        message: classified.message,
        correlationId,
        stage,
      });
    }
  };
}

export default createAuthHandler();
