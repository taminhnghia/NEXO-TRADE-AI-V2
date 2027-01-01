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
import { getAction, parseApiPath, readJsonBody, sendJson } from './_lib/http.js';
import { checkDistributedRateLimit, createRateLimiter } from './_lib/rateLimit.js';
import { getRuntime } from './_lib/runtime.js';

export function createAuthHandler(deps = {}) {
  const rateLimiter = deps.rateLimiter || createRateLimiter();
  return async function handler(req, res) {
    const { storage } = deps.storage ? deps : getRuntime();
    try {
      await storage.init();
    } catch (err) {
      return sendJson(res, 503, {
        ok: false,
        error: 'DATABASE_UNAVAILABLE',
        message: err?.message || 'Không kết nối được Neon PostgreSQL.',
      });
    }
    const action = req._nexoAction || getAction(req, req.method === 'DELETE' ? 'revoke' : 'status');
    const body = await readJsonBody(req);
    if (req._nexoPayloadTooLarge) {
      return sendJson(res, 413, {
        ok: false,
        error: 'PAYLOAD_TOO_LARGE',
        message: 'Payload vượt quá giới hạn 4MB.',
      });
    }
    if (req._nexoInvalidJson && req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 400, {
        ok: false,
        error: 'INVALID_JSON',
        message: 'Dữ liệu JSON gửi lên không hợp lệ.',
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
      });
    }

    // GET /api/auth?action=status|sessions
    if (req.method === 'GET') {
      const authConfig = await storage.getAuthConfig();
      const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
      const payload = buildAuthStatusPayload({
        authConfig,
        session: authCheck.ok ? authCheck.session : null,
        storageInfo,
        runtimeMode: storageInfo.runtimeMode,
        now,
      });
      if (authCheck.ok) {
        payload.sessions = await storage.listSessions(true);
      } else {
        payload.sessions = [];
      }
      return sendJson(res, 200, payload);
    }

    // POST /api/auth?action=setup
    if (req.method === 'POST' && action === 'setup') {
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
        });
      }
      if (getEnvPasscode()) {
        return sendJson(res, 403, {
          error: 'SETUP_LOCKED_BY_ENV',
          message: 'Biến môi trường ADMIN_PASSCODE đang được cấu hình. Hãy đăng nhập trực tiếp bằng passcode máy chủ.',
        });
      }
      const existing = await storage.getAuthConfig();
      if (existing) {
        return sendJson(res, 409, {
          error: 'ALREADY_CLAIMED',
          message: 'Tài khoản quản trị đã được thiết lập trước đó. Vui lòng đăng nhập.',
        });
      }
      const email = normalizeEmail(typeof body.email === 'string' ? body.email : '');
      const password = typeof body.password === 'string' ? body.password : '';
      if (!isValidEmail(email)) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_EMAIL', message: 'Email không hợp lệ.' });
      }
      if (password.length < 8 || password.length > 128) {
        return sendJson(res, 400, { ok: false, error: 'INVALID_PASSWORD', message: 'Mật khẩu cần tối thiểu 8 ký tự.' });
      }
      const { hash, salt } = hashPassword(password);
      const claimed = await storage.claimAuthConfig({ email, passwordHash: hash, salt, claimedAt: now });
      if (!claimed.ok) {
        return sendJson(res, 409, { error: 'ALREADY_CLAIMED', message: 'Tài khoản đã được thiết lập trên thiết bị khác.' });
      }
      const { token, tokenHash, sessionId } = createSessionToken();
      const deviceLabel = parseDeviceLabel(req);
      const session = await storage.createSession({ tokenHash, sessionId, email, deviceLabel, now });
      setSessionCookie(res, req, token);
      await storage.appendLog('AUTH', 'Thiết lập tài khoản bảo mật V6.1.1', `${email} · ${deviceLabel}`, 'good', now);
      return sendJson(res, 201, {
        ok: true,
        token,
        ...buildAuthStatusPayload({
          authConfig: claimed.config,
          session,
          storageInfo,
          runtimeMode: storageInfo.runtimeMode,
          now,
        }),
        sessions: await storage.listSessions(true),
      });
    }

    // POST /api/auth?action=login
    if (req.method === 'POST' && action === 'login') {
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
        });
      }
      const rawEmail = typeof body.email === 'string' ? body.email : '';
      const email = normalizeEmail(rawEmail || 'owner@local');
      const password = typeof body.password === 'string' ? body.password : '';
      if (!password) {
        return sendJson(res, 400, { ok: false, error: 'MISSING_PASSWORD', message: 'Vui lòng nhập mật khẩu hoặc passcode.' });
      }

      const authConfig = await storage.getAuthConfig();
      const hasEnv = !!getEnvPasscode();
      if (!hasEnv && !authConfig) {
        return sendJson(res, 409, {
          ok: false,
          error: 'SETUP_REQUIRED',
          message: 'Chưa có mật khẩu quản trị. Hãy hoàn tất thiết lập lần đầu.',
        });
      }

      // ADMIN_PASSCODE env var always overrides any claimed fallback hash.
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
        await storage.appendLog('AUTH', 'Đăng nhập thất bại', `${resolvedEmail.slice(0, 80)}`, 'bad', now).catch(() => {});
        return sendJson(res, 401, { ok: false, error: 'INVALID_CREDENTIALS', message: 'Email hoặc mật khẩu không chính xác.' });
      }

      const { token, tokenHash, sessionId } = createSessionToken();
      const deviceLabel = parseDeviceLabel(req);
      const session = await storage.createSession({ tokenHash, sessionId, email: resolvedEmail, deviceLabel, now });
      setSessionCookie(res, req, token);
      await storage.appendLog('AUTH', 'Đăng nhập xác thực 48h mới', `${resolvedEmail} · ${deviceLabel}`, 'good', now);
      return sendJson(res, 200, {
        ok: true,
        token,
        ...buildAuthStatusPayload({
          authConfig,
          session,
          storageInfo,
          runtimeMode: storageInfo.runtimeMode,
          now,
        }),
        sessions: await storage.listSessions(true),
      });
    }

    // POST /api/auth?action=logout
    if (req.method === 'POST' && action === 'logout') {
      const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
      if (authCheck.ok) {
        await storage.revokeSessionByTokenHash(authCheck.tokenHash, now);
        await storage.appendLog('AUTH', 'Đăng xuất phiên', authCheck.session.deviceLabel, 'info', now);
      } else if (authCheck.via === 'cookie' && !verifyCookieCsrf(req)) {
        return sendJson(res, 403, { error: 'CSRF_BLOCKED', message: 'Yêu cầu không hợp lệ.' });
      }
      clearSessionCookie(res, req);
      return sendJson(res, 200, { ok: true, authenticated: false });
    }

    // DELETE /api/auth?sessionId=... OR POST /api/auth?action=revoke
    if ((req.method === 'DELETE' || (req.method === 'POST' && action === 'revoke'))) {
      const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
      if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
      const pathSessionId = req.url ? parseApiPath(req.url).sessionId : null;
      const targetId = String(req.params?.sessionId || req.query?.sessionId || pathSessionId || body.sessionId || '').trim();
      if (!targetId) {
        return sendJson(res, 400, { ok: false, error: 'MISSING_SESSION_ID', message: 'Thiếu mã phiên cần thu hồi.' });
      }
      const revoked = await storage.revokeSessionById(targetId, now);
      if (!revoked) {
        return sendJson(res, 404, { error: 'SESSION_NOT_FOUND', message: 'Không tìm thấy phiên đang hoạt động.' });
      }
      await storage.appendLog('AUTH', 'Thu hồi phiên thiết bị', targetId.slice(0, 8), 'info', now);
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
      return sendJson(res, 200, { ok: true, revokedSessionId: targetId, sessions: await storage.listSessions(true) });
    }

    res.setHeader('Allow', 'GET, POST, DELETE');
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Phương thức không được hỗ trợ.' });
  };
}

export default createAuthHandler();
