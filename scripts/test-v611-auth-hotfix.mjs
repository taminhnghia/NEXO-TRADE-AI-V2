import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { APP_VERSION, AUTH_MAX_AGE_MS, LIVE_TRADING_ENABLED, PAPER_ONLY } from '../api/_lib/constants.js';
import { getAction, readJsonBody } from '../api/_lib/http.js';
import { createStorage } from '../api/_lib/storage.js';
import { createAuthHandler } from '../api/auth.js';

function mockReq({
  method = 'GET',
  url = '/',
  query = {},
  body = undefined,
  headers = {},
  params = {},
  action = null,
  secure = true,
} = {}) {
  const normalized = {};
  for (const [k, v] of Object.entries(headers)) normalized[k.toLowerCase()] = v;
  const req = {
    method,
    url,
    query,
    params,
    headers: normalized,
    secure,
    _nexoAction: action,
  };
  if (body !== undefined) req.body = body;
  return req;
}

function mockStreamReq({ method = 'POST', url = '/api/auth/login', raw = '', headers = {} } = {}) {
  const stream = Readable.from(raw ? [Buffer.from(raw, 'utf-8')] : []);
  stream.method = method;
  stream.url = url;
  stream.query = {};
  stream.params = {};
  stream.secure = true;
  stream.headers = { 'content-type': 'application/json', ...headers };
  return stream;
}

function mockRes() {
  const headers = {};
  let statusCode = 200;
  let payload = null;
  return {
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { statusCode = code; return this; },
    json(data) { payload = data; this.headersSent = true; return this; },
    get statusCode() { return statusCode; },
    get body() { return payload; },
    get headers() { return headers; },
  };
}

function extractCookieValue(setCookieHeader, name = 'nexo_session') {
  const raw = String(setCookieHeader || '');
  const m = raw.match(new RegExp(`${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

async function run() {
  // 0. Hard safety & unified V6.1.1 version invariants
  assert.equal(APP_VERSION, '10.0.0');
  assert.equal(PAPER_ONLY, true);
  assert.equal(LIVE_TRADING_ENABLED, false);
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(pkg.version, '10.0.0');
  const apiFiles = fs.readdirSync('api').filter((f) => f.endsWith('.js'));
  assert.deepEqual(apiFiles.sort(), ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);

  // 1. Routing parity: /api/auth/login vs /api/auth?action=login
  assert.equal(getAction(mockReq({ method: 'POST', url: '/api/auth/login' })), 'login');
  assert.equal(getAction(mockReq({ method: 'POST', url: '/api/auth?action=login' })), 'login');
  assert.equal(getAction(mockReq({ method: 'POST', url: '/api/auth/login', query: {} })), 'login');
  assert.equal(getAction(mockReq({ method: 'GET', url: '/api/auth/status' })), 'status');
  assert.equal(getAction(mockReq({ method: 'GET', url: '/api/auth?action=status' })), 'status');
  assert.equal(getAction(mockReq({ method: 'DELETE', url: '/api/auth/sessions/abc-123' })), 'revoke');

  // 2. Body parsing parity: object, Buffer, string, raw Readable stream, malformed JSON
  {
    const fromObj = await readJsonBody(mockReq({ method: 'POST', body: { password: 'p1' } }));
    assert.equal(fromObj.password, 'p1');
    const fromBuf = await readJsonBody(mockReq({ method: 'POST', body: Buffer.from('{"password":"p2"}') }));
    assert.equal(fromBuf.password, 'p2');
    const fromStr = await readJsonBody(mockReq({ method: 'POST', body: '{"password":"p3"}' }));
    assert.equal(fromStr.password, 'p3');
    const fromStream = await readJsonBody(mockStreamReq({ raw: '{"password":"p4"}' }));
    assert.equal(fromStream.password, 'p4');
    const badReq = mockStreamReq({ raw: '{broken' });
    await readJsonBody(badReq);
    assert.equal(badReq._nexoInvalidJson, true);
    const arrayReq = mockReq({ method: 'POST', body: '["not-an-object"]' });
    await readJsonBody(arrayReq);
    assert.equal(arrayReq._nexoInvalidJson, true);
  }

  let clock = 1_850_000_000_000;
  const now = () => clock;
  const storage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
  await storage.init();
  const authHandler = createAuthHandler({ storage, now });

  const prevPasscode = process.env.ADMIN_PASSCODE;
  const secretV1 = 'NexoPassV1!Secure2027';
  const secretV2 = 'NexoPassV2!Rotated2027';
  process.env.ADMIN_PASSCODE = secretV1;

  try {
    // 3. Invalid JSON & missing/non-string password errors
    {
      const rBadJson = mockRes();
      await authHandler(mockStreamReq({ url: '/api/auth/login', raw: '{not-json' }), rBadJson);
      assert.equal(rBadJson.statusCode, 400);
      assert.equal(rBadJson.body.ok, false);
      assert.equal(rBadJson.body.error, 'INVALID_JSON');

      const rEmpty = mockRes();
      await authHandler(mockStreamReq({ url: '/api/auth/login', raw: '' }), rEmpty);
      assert.equal(rEmpty.statusCode, 400);
      assert.equal(rEmpty.body.error, 'MISSING_PASSWORD');

      const rNonStr = mockRes();
      await authHandler(mockReq({ method: 'POST', url: '/api/auth?action=login', body: { password: { hack: true } } }), rNonStr);
      assert.equal(rNonStr.statusCode, 400);
      assert.equal(rNonStr.body.error, 'MISSING_PASSWORD');
    }

    // 4. Fresh login parity on both /api/auth/login (raw stream) and /api/auth?action=login (object)
    let session1Token = null;
    let session1Cookie = null;
    let session1Id = null;
    {
      const rPath = mockRes();
      await authHandler(
        mockStreamReq({
          method: 'POST',
          url: '/api/auth/login',
          raw: JSON.stringify({ email: 'owner@nexotrade.local', password: secretV1 }),
          headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130' },
        }),
        rPath
      );
      assert.equal(rPath.statusCode, 200);
      assert.equal(rPath.body.ok, true);
      assert.equal(rPath.body.authenticated, true);
      assert.equal(rPath.body.hasEnvPasscode, true);
      assert.equal(rPath.body.appVersion, '10.0.0');
      assert.equal(rPath.body.authExpired48h, false);
      assert.equal(rPath.body.canOpenNewOrders, true);
      assert.ok(rPath.body.token && typeof rPath.body.token === 'string');
      assert.ok(!JSON.stringify(rPath.body).includes(secretV1), 'Passcode must never appear in response');
      session1Token = rPath.body.token;
      session1Id = rPath.body.sessionId;
      session1Cookie = extractCookieValue(rPath.getHeader('set-cookie'));
      assert.equal(session1Cookie, session1Token);
      assert.match(rPath.getHeader('set-cookie'), /HttpOnly/i);
      assert.match(rPath.getHeader('set-cookie'), /Secure/i);
      assert.match(rPath.getHeader('set-cookie'), /SameSite=None/i);
      assert.match(rPath.getHeader('set-cookie'), /Partitioned/i);

      const rQuery = mockRes();
      await authHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth?action=login',
          query: { action: 'login' },
          body: Buffer.from(JSON.stringify({ email: 'owner@nexotrade.local', password: secretV1 })),
        }),
        rQuery
      );
      assert.equal(rQuery.statusCode, 200);
      assert.equal(rQuery.body.ok, true);
      assert.equal(rQuery.body.authenticated, true);
      assert.equal(rQuery.body.appVersion, '10.0.0');
      assert.notEqual(rQuery.body.sessionId, session1Id);
    }

    // 5. Existing session verified identically via /api/auth/status & /api/auth?action=status (cookie and bearer)
    {
      const rCookie = mockRes();
      await authHandler(
        mockReq({
          method: 'GET',
          url: '/api/auth/status',
          headers: { cookie: `nexo_session=${encodeURIComponent(session1Cookie)}` },
        }),
        rCookie
      );
      assert.equal(rCookie.statusCode, 200);
      assert.equal(rCookie.body.authenticated, true);
      assert.equal(rCookie.body.sessionId, session1Id);
      assert.equal(rCookie.body.appVersion, '10.0.0');

      const rBearer = mockRes();
      await authHandler(
        mockReq({
          method: 'GET',
          url: '/api/auth?action=status',
          query: { action: 'status' },
          headers: { authorization: `Bearer ${session1Token}` },
        }),
        rBearer
      );
      assert.equal(rBearer.statusCode, 200);
      assert.equal(rBearer.body.authenticated, true);
      assert.equal(rBearer.body.sessionId, session1Id);

      // Stale invalid bearer token returns authenticated: false without crashing
      const rStale = mockRes();
      await authHandler(
        mockReq({
          method: 'GET',
          url: '/api/auth/status',
          headers: { authorization: 'Bearer stale-revoked-token' },
        }),
        rStale
      );
      assert.equal(rStale.statusCode, 200);
      assert.equal(rStale.body.authenticated, false);
      assert.deepEqual(rStale.body.sessions, []);
    }

    // 6. Incorrect password rejected with 401 INVALID_CREDENTIALS and level 'bad' audit log
    {
      const wrong = 'TotallyWrong#999';
      const rWrong = mockRes();
      await authHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth/login',
          body: { email: 'owner@nexotrade.local', password: wrong },
        }),
        rWrong
      );
      assert.equal(rWrong.statusCode, 401);
      assert.equal(rWrong.body.ok, false);
      assert.equal(rWrong.body.error, 'INVALID_CREDENTIALS');
      assert.ok(!JSON.stringify(rWrong.body).includes(wrong));
      assert.ok(!JSON.stringify(rWrong.body).includes(secretV1));
      const logs = await storage.listLogs(10);
      const failLog = logs.find((l) => l.title === 'Đăng nhập thất bại');
      assert.ok(failLog, 'Failed login must be audit-logged');
      assert.equal(failLog.level, 'bad', 'Failed login audit level must match SQL CHECK constraint');
    }

    // 7. Expired session (>48h) flagged clearly and re-login refreshes window
    {
      clock += AUTH_MAX_AGE_MS + 5_000;
      const rExp = mockRes();
      await authHandler(
        mockReq({
          method: 'GET',
          url: '/api/auth/status',
          headers: { cookie: `nexo_session=${encodeURIComponent(session1Cookie)}` },
        }),
        rExp
      );
      assert.equal(rExp.statusCode, 200);
      assert.equal(rExp.body.authenticated, true);
      assert.equal(rExp.body.authExpired48h, true);
      assert.equal(rExp.body.canOpenNewOrders, false);

      const rRenew = mockRes();
      await authHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth/login',
          body: { email: 'owner@nexotrade.local', password: secretV1 },
        }),
        rRenew
      );
      assert.equal(rRenew.statusCode, 200);
      assert.equal(rRenew.body.authExpired48h, false);
      assert.equal(rRenew.body.canOpenNewOrders, true);
    }

    // 8. Password rotation: old ADMIN_PASSCODE rejected, new accepted, revoked session rejected
    {
      process.env.ADMIN_PASSCODE = secretV2;
      const rOld = mockRes();
      await authHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth/login',
          body: { email: 'owner@nexotrade.local', password: secretV1 },
        }),
        rOld
      );
      assert.equal(rOld.statusCode, 401);
      assert.equal(rOld.body.error, 'INVALID_CREDENTIALS');

      const rNew = mockRes();
      await authHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth/login',
          headers: { authorization: `Bearer ${session1Token}` },
          body: { email: 'owner@nexotrade.local', password: secretV2 },
        }),
        rNew
      );
      assert.equal(rNew.statusCode, 200);
      assert.equal(rNew.body.ok, true);
      assert.equal(rNew.body.authenticated, true);
      assert.notEqual(rNew.body.token, session1Token);
      assert.ok(!JSON.stringify(rNew.body).includes(secretV2));

      // Revoke old session using path-segment DELETE /api/auth/sessions/:sessionId
      const rRevoke = mockRes();
      await authHandler(
        mockReq({
          method: 'DELETE',
          url: `/api/auth/sessions/${encodeURIComponent(session1Id)}`,
          headers: { authorization: `Bearer ${rNew.body.token}` },
        }),
        rRevoke
      );
      assert.equal(rRevoke.statusCode, 200);
      assert.equal(rRevoke.body.revokedSessionId, session1Id);

      // Revoked stale token must no longer authenticate
      const rAfter = mockRes();
      await authHandler(
        mockReq({
          method: 'GET',
          url: '/api/auth/status',
          headers: { authorization: `Bearer ${session1Token}` },
        }),
        rAfter
      );
      assert.equal(rAfter.statusCode, 200);
      assert.equal(rAfter.body.authenticated, false);
    }
  } finally {
    if (prevPasscode === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prevPasscode;
  }

  // 8b. P0 Production Login HTTP 500 regressions: structured JSON, correlationId, rate-limit fallback, non-fatal audit/list
  {
    const prevP = process.env.ADMIN_PASSCODE;
    const p0Secret = 'NexoP0Test!2027';
    process.env.ADMIN_PASSCODE = p0Secret;
    try {
      // (a) Missing nexo.auth_rate_limits (PG 42P01) must fall back to instance limiter, return 200 OK JSON + X-Nexo-Request-Id, and still enforce 429
      const baseStorage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
      await baseStorage.init();
      const missingRlStorage = {
        ...baseStorage,
        async consumeRateLimit() {
          const e = new Error('relation "nexo.auth_rate_limits" does not exist');
          e.code = '42P01';
          throw e;
        },
      };
      const rlHandler = createAuthHandler({ storage: missingRlStorage, now });

      // Desktop UA fresh login
      const rDesk = mockRes();
      await rlHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', 'x-forwarded-for': '203.0.113.10' },
          body: { email: 'owner@nexotrade.local', password: p0Secret },
        }),
        rDesk
      );
      assert.equal(rDesk.statusCode, 200);
      assert.equal(rDesk.body.ok, true);
      assert.equal(rDesk.body.authenticated, true);
      assert.equal(rDesk.body.rateLimitMode, 'instance-fallback');
      assert.match(String(rDesk.body.correlationId || ''), /^[a-f0-9]{12}$/);
      assert.equal(rDesk.getHeader('x-nexo-request-id'), rDesk.body.correlationId);
      assert.ok(extractCookieValue(rDesk.getHeader('set-cookie')));

      // Mobile UA fresh login
      const rMob = mockRes();
      await rlHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1', 'x-forwarded-for': '203.0.113.11' },
          body: { email: 'owner@nexotrade.local', password: p0Secret },
        }),
        rMob
      );
      assert.equal(rMob.statusCode, 200);
      assert.equal(rMob.body.ok, true);
      assert.equal(rMob.body.authenticated, true);
      assert.ok(extractCookieValue(rMob.getHeader('set-cookie')));

      // Brute-force still triggers 429 RATE_LIMITED under fallback limiter (max 8 attempts per IP window)
      let hit429 = false;
      for (let i = 0; i < 10; i += 1) {
        const rr = mockRes();
        await rlHandler(
          mockReq({
            method: 'POST',
            url: '/api/auth/login',
            headers: { 'x-forwarded-for': '203.0.113.10' },
            body: { email: 'owner@nexotrade.local', password: 'wrong' },
          }),
          rr
        );
        if (rr.statusCode === 429) {
          assert.equal(rr.body.ok, false);
          assert.equal(rr.body.error, 'RATE_LIMITED');
          assert.ok(rr.body.correlationId);
          hit429 = true;
          break;
        }
      }
      assert.equal(hit429, true, 'Fallback rate limiter must still enforce 429 after 8 attempts');

      // (b) Unexpected DB error in createSession returns structured JSON (no HTML 500, no secret leak)
      const failCreateStorage = {
        ...baseStorage,
        async createSession() {
          const e = new Error(`DB crash with secret ${p0Secret} postgres://user:pass@host/db`);
          e.code = '22P02';
          throw e;
        },
      };
      const failHandler = createAuthHandler({ storage: failCreateStorage, now });
      const rDbErr = mockRes();
      await failHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'x-forwarded-for': '203.0.113.22' },
          body: { email: 'owner@nexotrade.local', password: p0Secret },
        }),
        rDbErr
      );
      assert.equal(rDbErr.statusCode, 500);
      assert.equal(rDbErr.body.ok, false);
      assert.equal(rDbErr.body.error, 'DB_CONSTRAINT_ERROR');
      assert.equal(rDbErr.body.stage, 'create_session');
      assert.match(String(rDbErr.body.correlationId || ''), /^[a-f0-9]{12}$/);
      assert.equal(rDbErr.getHeader('x-nexo-request-id'), rDbErr.body.correlationId);
      const serializedErr = JSON.stringify(rDbErr.body);
      assert.equal(serializedErr.includes(p0Secret), false, 'Error JSON must never leak passcode');
      assert.equal(serializedErr.includes('postgres://'), false, 'Error JSON must never leak DB URL');

      // (c) Non-fatal appendLog & listSessions failures after createSession still return 200 OK JSON with valid token & cookie
      const flakyPostStorage = {
        ...baseStorage,
        async appendLog() { throw new Error('audit log insert failed'); },
        async listSessions() { throw new Error('listSessions transient timeout'); },
      };
      const flakyHandler = createAuthHandler({ storage: flakyPostStorage, now });
      const rFlaky = mockRes();
      await flakyHandler(
        mockReq({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'x-forwarded-for': '203.0.113.33' },
          body: { email: 'owner@nexotrade.local', password: p0Secret },
        }),
        rFlaky
      );
      assert.equal(rFlaky.statusCode, 200);
      assert.equal(rFlaky.body.ok, true);
      assert.equal(rFlaky.body.authenticated, true);
      assert.ok(rFlaky.body.token);
      assert.equal(extractCookieValue(rFlaky.getHeader('set-cookie')), rFlaky.body.token);
      assert.equal(Array.isArray(rFlaky.body.sessions), true);
      assert.equal(rFlaky.body.sessions.length, 1);
      assert.equal(rFlaky.body.sessions[0].sessionId, rFlaky.body.sessionId);
    } finally {
      if (prevP === undefined) delete process.env.ADMIN_PASSCODE;
      else process.env.ADMIN_PASSCODE = prevP;
    }
  }

  // 9. Frontend public/cloud-sync.js + public/index.html regression checks
  const cloudSync = fs.readFileSync('public/cloud-sync.js', 'utf8');
  assert.equal(/V5\.9\.3/.test(cloudSync), false, 'public/cloud-sync.js must not contain stale V5.9.3 labels');
  assert.ok(cloudSync.includes('V10.0.0'), 'public/cloud-sync.js must display V10.0.0');
  assert.ok(cloudSync.includes('authSubmitting'), 'Must guard against concurrent login submissions');
  assert.ok(cloudSync.includes('draftPassword') && cloudSync.includes('draftReauthPassword'), 'Must preserve typed drafts across renders');
  assert.ok(cloudSync.includes('skipAuth: true'), 'Login/setup/reauth must bypass stale in-memory bearerToken');
  assert.ok(cloudSync.includes("new CustomEvent('nexo-auth-changed'"), 'Must dispatch nexo-auth-changed for ui-terminal sync');
  assert.ok(cloudSync.includes('INVALID_JSON_RESPONSE'), 'Must detect non-JSON server responses');
  assert.ok(cloudSync.includes('formatApiError'), 'Must display HTTP status and server error code');
  assert.ok(cloudSync.includes('bearerToken = r.data.token || null'), 'Reauth must never keep old stale bearerToken');
  assert.equal(/\.innerHTML\b/.test(cloudSync), false, 'cloud-sync.js must contain zero innerHTML');
  assert.equal(/\beval\s*\(/.test(cloudSync), false, 'cloud-sync.js must contain zero eval');
  assert.equal(/new Function\b/.test(cloudSync), false, 'cloud-sync.js must contain zero new Function');

  const html = fs.readFileSync('public/index.html', 'utf8');
  assert.ok(html.includes('<title>NEXO Trade AI V10.0.0 — Trading Terminal (Paper & Bitget Demo)</title>'));
  assert.match(html, /id="appVersionBadge"[^>]*>V10\.0\.0/);
  assert.ok(html.includes('data-nexo-auth="locked"'));
  assert.ok(html.includes('cloud-sync.js?v=10.0.0'));
  assert.equal(/\?v=6\.0\.0|\?v=6\.1\.1/.test(html), false, 'No stale script version refs in index.html');
  assert.match(html, /<canvas id="fChart" aria-label="[^"]+"><\/canvas>/);

  console.log('V6.1.1 AUTHENTICATION HOTFIX REGRESSION TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
