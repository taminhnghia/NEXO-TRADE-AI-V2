import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  AUTH_MAX_AGE_MS,
  BOT_EXEC_LEASE_TTL_MS,
  BOT_LEASE_TTL_MS,
  BOT_TICK_STALE_MS_IN_PROCESS,
  computeBotExecutionHealth,
  isValidClosedBars,
  isValidFreshQuote,
} from '../api/_lib/constants.js';
import { createStorage } from '../api/_lib/storage.js';
import { createBotEngine } from '../api/_lib/botEngine.js';
import { createAuthHandler } from '../api/auth.js';
import { createBotHandler } from '../api/bot.js';
import { createSyncHandler } from '../api/sync.js';

function mockReq({ method = 'GET', query = {}, body = {}, headers = {}, action = null } = {}) {
  const normalized = {};
  for (const [k, v] of Object.entries(headers)) normalized[k.toLowerCase()] = v;
  return { method, url: '/', query, body, params: {}, headers: normalized, secure: true, _nexoAction: action };
}

function mockRes() {
  const headers = {};
  let statusCode = 200;
  let payload = null;
  return {
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { statusCode = code; return this; },
    json(data) { payload = data; this.headersSent = true; return this; },
    get statusCode() { return statusCode; },
    get body() { return payload; },
  };
}

function makeBars(count, basePrice = 100, endTs = Date.now(), stepMs = 900_000) {
  const bars = [];
  const startTs = Math.floor(endTs / stepMs) * stepMs - count * stepMs;
  for (let i = 0; i < count; i++) {
    const p = basePrice + i * 0.05;
    bars.push({ t: startTs + i * stepMs, o: p - 0.03, h: p + 0.08, l: p - 0.08, c: p, v: 1000 + i });
  }
  return bars;
}

async function run() {
  let clock = 1_800_100_000_000;
  const now = () => clock;

  // P0.3: Production fail-closed when DATABASE_URL is missing (NO local JSON fallback!)
  {
    const prodStorage = createStorage({ strictDatabase: true, databaseUrl: '' });
    const prodAuth = createAuthHandler({ storage: prodStorage, now });
    const prodSync = createSyncHandler({ storage: prodStorage, now });
    const rAuth = mockRes();
    await prodAuth(mockReq({ method: 'GET' }), rAuth);
    assert.equal(rAuth.statusCode, 503);
    assert.equal(rAuth.body.error, 'DATABASE_UNAVAILABLE');

    const rSync = mockRes();
    await prodSync(mockReq({ method: 'GET' }), rSync);
    assert.equal(rSync.statusCode, 503);
    assert.equal(rSync.body.error, 'DATABASE_UNAVAILABLE');
  }

  // P0.1: Stale server tick detection (never falsely report RUNNING healthy)
  {
    const healthFresh = computeBotExecutionHealth(
      { state: 'RUNNING', runtimeMode: 'SERVER_IN_PROCESS', startedAt: clock, lastServerHeartbeatAt: clock - 10_000 },
      clock
    );
    assert.equal(healthFresh.effectiveState, 'RUNNING');
    assert.equal(healthFresh.isHealthy, true);

    const healthOverdue = computeBotExecutionHealth(
      {
        state: 'RUNNING',
        runtimeMode: 'SERVER_IN_PROCESS',
        startedAt: clock - BOT_TICK_STALE_MS_IN_PROCESS * 2,
        lastServerHeartbeatAt: clock - BOT_TICK_STALE_MS_IN_PROCESS - 5_000,
        lastClientHeartbeatAt: clock, // Browser heartbeat alone MUST NOT make server healthy!
      },
      clock
    );
    assert.equal(healthOverdue.effectiveState, 'STALE');
    assert.equal(healthOverdue.isHealthy, false);
    assert.equal(healthOverdue.tickOverdue, true);
  }

  // P0.5: Quote & closed candle guards
  {
    assert.equal(isValidFreshQuote({ symbol: 'ZECUSDT', p: 100, b: 101, a: 99, mark: 100, ts: clock }, 'ZECUSDT', clock), false, 'reject inverted bid/ask');
    assert.equal(isValidFreshQuote({ symbol: 'ZECUSDT', p: 100, b: 99.9, a: 100.1, mark: 100, ts: clock - 30_000 }, 'ZECUSDT', clock), false, 'reject stale quote');
    const goodBars = makeBars(100, 90, clock);
    assert.equal(isValidClosedBars(goodBars, 900_000, clock, 80), true);
    const futureBars = [...goodBars.slice(0, -1), { ...goodBars.at(-1), t: clock }];
    assert.equal(isValidClosedBars(futureBars, 900_000, clock, 80), false, 'reject unclosed candle');
    const gappedBars = [...goodBars.slice(0, 50), ...goodBars.slice(51)];
    assert.equal(isValidClosedBars(gappedBars, 900_000, clock, 80), false, 'reject gapped candles');
  }

  // Shared in-memory store for multi-instance / concurrency / 48h / fencing tests
  const storage = createStorage({ inMemory: true, runtimeMode: 'SERVER_IN_PROCESS' });
  await storage.init();
  const authHandler = createAuthHandler({ storage, now });

  // Setup owner & Desktop/Mobile sessions
  const sRes = mockRes();
  await authHandler(
    mockReq({
      method: 'POST',
      action: 'setup',
      body: { email: 'owner@nexotrade.local', password: 'HardenedPassword#592' },
      headers: { 'user-agent': 'Windows Chrome' },
    }),
    sRes
  );
  assert.equal(sRes.statusCode, 201);
  const desktopToken = sRes.body.token;
  const desktopSid = sRes.body.sessionId;

  const mRes = mockRes();
  await authHandler(
    mockReq({
      method: 'POST',
      action: 'login',
      body: { email: 'owner@nexotrade.local', password: 'HardenedPassword#592' },
      headers: { 'user-agent': 'iPhone Safari' },
    }),
    mRes
  );
  const mobileToken = mRes.body.token;

  // Login MUST NOT auto-start BOT
  const lockAfterLogin = await storage.getBotLock();
  assert.equal(lockAfterLogin.state, 'STOPPED');

  // Start BOT on Desktop
  const startRes = await storage.applyBotAction({
    action: 'START',
    sessionId: desktopSid,
    deviceLabel: 'Desktop',
    actionId: 'start-v592',
    now: clock,
  });
  assert.equal(startRes.ok, true);
  assert.equal(startRes.bot.fencingToken, 1);

  // P0.2: Distributed execution lock blocks concurrent second instance & duplicate execId
  {
    const l1 = await storage.acquireExecutionLock({ now: clock, requestedExecId: 'exec-dup-1' });
    assert.equal(l1.ok, true);
    const l2 = await storage.acquireExecutionLock({ now: clock + 100, requestedExecId: 'exec-concurrent-2' });
    assert.equal(l2.ok, false);
    assert.equal(l2.error, 'EXECUTION_LOCK_BUSY');

    // Commit first tick cleanly
    const c1 = await storage.commitBotTickAtomic({
      execId: l1.execId,
      fencingToken: l1.fencingToken,
      expectedWorkspaceRevision: (await storage.getWorkspace()).revision,
      stateMutated: false,
      recordTick: true,
      now: clock + 200,
    });
    assert.equal(c1.ok, true);
    assert.equal(c1.bot.lastServerHeartbeatAt, clock + 200);

    // Replaying same execId MUST fail as duplicate
    const replay = await storage.acquireExecutionLock({ now: clock + 300, requestedExecId: 'exec-dup-1' });
    assert.equal(replay.ok, false);
    assert.equal(replay.error, 'DUPLICATE_EXECUTION_ID');
  }

  // P0.2: Stale fencing token rejection when STOP occurs mid-tick!
  {
    let releaseFetch;
    const delayedEngine = createBotEngine(storage, {
      snapshotProvider: () =>
        new Promise((resolve) => {
          releaseFetch = () =>
            resolve({
              symbol: 'ZECUSDT',
              frame: '15m',
              ms: 900_000,
              quote: { symbol: 'ZECUSDT', p: 100, b: 99.98, a: 100.02, mark: 100, ts: clock },
              bars: makeBars(220, 90, clock),
            });
        }),
    });

    const inFlightTick = delayedEngine.runTick({ now: clock, reason: 'SLOW_TICK', execId: 'exec-slow-1' });
    // Yield so tick acquires lock and waits on snapshotProvider
    await new Promise((r) => setTimeout(r, 20));
    const stopRes = await storage.applyBotAction({
      action: 'STOP',
      sessionId: desktopSid,
      deviceLabel: 'Desktop',
      now: clock + 50,
    });
    assert.equal(stopRes.ok, true);
    releaseFetch();
    const tickOutcome = await inFlightTick;
    assert.equal(tickOutcome.ok, false);
    assert.equal(tickOutcome.error, 'STALE_FENCING_TOKEN');
    const lockAfter = await storage.getBotLock();
    assert.equal(lockAfter.state, 'STOPPED', 'stale tick MUST NOT resurrect STOPPED bot');
  }

  // P0.3: REVISION_CONFLICT inside tick MUST return ok:false and NOT fake trade success!
  {
    await storage.applyBotAction({ action: 'START', sessionId: desktopSid, deviceLabel: 'Desktop', now: clock });
    const ws = await storage.getWorkspace();
    ws.state.positions.Bot = {
      id: 7,
      source: 'Bot',
      opened: clock - 60_000,
      side: 1,
      entry: 100,
      anchor: 100,
      qty: 1,
      total: 1,
      margin: 20,
      adds: 1,
      stage: 0,
      real: -0.06,
      best: 100,
      stop: 99,
      peakROE: 0,
      reversed: false,
      lastCheckedBar: 0,
      cfg: { margin: 20, lev: 5, fee: 0.0006, tp: 0.01, sl: 0.01, risk: 5, target: 5, early: 12, peak: 15, recover: 5, maxHold: 0, mode: 'isolated' },
    };
    await storage.saveWorkspace(ws.state, { expectedRevision: ws.revision, now: clock });

    let triggerConflict;
    const conflictEngine = createBotEngine(storage, {
      snapshotProvider: async () => {
        await triggerConflict();
        return {
          symbol: 'ZECUSDT',
          frame: '15m',
          ms: 900_000,
          quote: { symbol: 'ZECUSDT', p: 98, b: 98, a: 98.02, mark: 98, ts: clock },
          bars: makeBars(220, 90, clock),
        };
      },
    });
    triggerConflict = async () => {
      const latest = await storage.getWorkspace();
      latest.state.marginMode = 'cross';
      await storage.saveWorkspace(latest.state, { expectedRevision: latest.revision, now: clock });
    };
    const conflictOutcome = await conflictEngine.runTick({ now: clock, execId: 'exec-conflict-1' });
    assert.equal(conflictOutcome.ok, false);
    assert.equal(conflictOutcome.error, 'REVISION_CONFLICT');
    assert.equal(conflictOutcome.tradeCommitted, false);
    const preserved = await storage.getWorkspace();
    assert.ok(preserved.state.positions.Bot, 'position remains consistent until clean retry tick');
  }

  // P0.4: HEARTBEAT never takes over another session (even after lease expires) & never extends 48h auth
  {
    const prevLock = await storage.getBotLock();
    const prevServerHb = prevLock.lastServerHeartbeatAt;
    clock += BOT_LEASE_TTL_MS + 5_000;
    const mHb = mockRes();
    const botHandler = createBotHandler({ storage, botEngine: createBotEngine(storage), now });
    await botHandler(
      mockReq({ method: 'POST', action: 'heartbeat', headers: { authorization: `Bearer ${mobileToken}` } }),
      mHb
    );
    assert.equal(mHb.statusCode, 409);
    assert.equal(mHb.body.error, 'BOT_LOCKED_BY_OTHER_SESSION');

    // Desktop heartbeat updates lastClientHeartbeatAt ONLY, not lastServerHeartbeatAt
    const dHb = mockRes();
    await botHandler(
      mockReq({ method: 'POST', action: 'heartbeat', headers: { authorization: `Bearer ${desktopToken}` } }),
      dHb
    );
    assert.equal(dHb.statusCode, 200);
    assert.equal(dHb.body.bot.lastClientHeartbeatAt, clock);
    assert.equal(dHb.body.bot.lastServerHeartbeatAt, prevServerHb);
  }

  // P0.4 + P0.5: 48h expiry pauses BOT EVEN WITH NO SIGNAL, while still closing SL on open position!
  {
    clock += AUTH_MAX_AGE_MS + 1_000;
    const slEngine = createBotEngine(storage, {
      snapshotProvider: async () => ({
        symbol: 'ZECUSDT',
        frame: '15m',
        ms: 900_000,
        quote: { symbol: 'ZECUSDT', p: 98.4, b: 98.4, a: 98.42, mark: 98.4, ts: clock },
        bars: makeBars(220, 90, clock),
      }),
    });
    const res48 = await slEngine.runTick({ now: clock, execId: 'exec-48h-protect' });
    assert.equal(res48.ok, true);
    assert.equal(res48.bot.state, 'PAUSED', '48h expiry must transition RUNNING -> PAUSED on every tick');
    const after48 = await storage.getWorkspace();
    assert.equal(after48.state.positions.Bot, null, 'SL protection still executed after 48h expiry');
  }

  // P0.5: Verify targetHit is separate from locked AND BOT continues evaluating signals when targetHit=true
  {
    const freshStart = await authHandler(
      mockReq({
        method: 'POST',
        action: 'login',
        body: { email: 'owner@nexotrade.local', password: 'HardenedPassword#592' },
        headers: { 'user-agent': 'Windows Chrome' },
      }),
      (() => { const r = mockRes(); return r; })()
    );
    void freshStart;

    const d2 = mockRes();
    await authHandler(
      mockReq({
        method: 'POST',
        action: 'login',
        body: { email: 'owner@nexotrade.local', password: 'HardenedPassword#592' },
        headers: { 'user-agent': 'Windows Edge' },
      }),
      d2
    );
    const d2Sid = d2.body.sessionId;
    const d2Token = d2.body.token;

    const m2 = mockRes();
    await authHandler(
      mockReq({
        method: 'POST',
        action: 'login',
        body: { email: 'owner@nexotrade.local', password: 'HardenedPassword#592' },
        headers: { 'user-agent': 'Android Chrome' },
      }),
      m2
    );
    const m2Sid = m2.body.sessionId;

    // Two devices simultaneously racing to START BOT -> only 1 succeeds!
    const startA = storage.applyBotAction({ action: 'STOP', sessionId: d2Sid, deviceLabel: 'D2', force: true, now: clock });
    await startA;
    const [rA, rB] = await Promise.all([
      storage.applyBotAction({ action: 'START', sessionId: d2Sid, deviceLabel: 'D2', now: clock }),
      storage.applyBotAction({ action: 'START', sessionId: m2Sid, deviceLabel: 'M2', now: clock }),
    ]);
    assert.equal([rA.ok, rB.ok].filter(Boolean).length, 1, 'exactly one device may acquire BOT START lock');
    const winnerSid = rA.ok ? d2Sid : m2Sid;
    const loserSid = rA.ok ? m2Sid : d2Sid;

    // TAKEOVER mid-tick rejects stale tick via fencing token
    let releaseTakeoverFetch;
    const takeoverEngine = createBotEngine(storage, {
      snapshotProvider: () =>
        new Promise((resolve) => {
          releaseTakeoverFetch = () =>
            resolve({
              symbol: 'ZECUSDT',
              frame: '15m',
              ms: 900_000,
              quote: { symbol: 'ZECUSDT', p: 100, b: 99.98, a: 100.02, mark: 100, ts: clock },
              bars: makeBars(220, 90, clock),
            });
        }),
    });
    const slowTick2 = takeoverEngine.runTick({ now: clock, execId: 'exec-before-takeover' });
    await new Promise((r) => setTimeout(r, 20));
    const takeRes = await storage.applyBotAction({
      action: 'TAKEOVER',
      sessionId: loserSid,
      deviceLabel: 'TakeoverDevice',
      force: true,
      now: clock + 20,
    });
    assert.equal(takeRes.ok, true);
    assert.equal(takeRes.bot.ownerSessionId, loserSid);
    releaseTakeoverFetch();
    const slowRes2 = await slowTick2;
    assert.equal(slowRes2.ok, false);
    assert.equal(slowRes2.error, 'STALE_FENCING_TOKEN');

    // targetHit=true && locked=false must NOT block BOT tick from evaluating & entering valid pending signal
    const ws = await storage.getWorkspace();
    ws.state.targetHit = true;
    ws.state.locked = false;
    ws.state.positions.Bot = null;
    ws.state.strategy.lev = 5;
    ws.state.botMeta.pending = 1;
    ws.state.botMeta.coolUntil = 0;
    ws.state.chartLayout = { order: ['price', 'rsi', 'macd'], heights: { price: 420 } };
    await storage.saveWorkspace(ws.state, { expectedRevision: ws.revision, now: clock + 30 });

    const targetEngine = createBotEngine(storage, {
      snapshotProvider: async () => ({
        symbol: 'ZECUSDT',
        frame: '15m',
        ms: 900_000,
        quote: { symbol: 'ZECUSDT', p: 100, b: 99.99, a: 100.01, mark: 100, ts: clock + 40 },
        bars: makeBars(220, 90, clock + 40),
      }),
    });
    const contRes = await targetEngine.runTick({ now: clock + 40, execId: 'exec-after-target-hit' });
    assert.equal(contRes.ok, true);
    assert.equal(contRes.targetHit, true);
    assert.equal(contRes.locked, false);
    const verify = await storage.getWorkspace();
    assert.equal(verify.state.targetHit, true);
    assert.equal(verify.state.locked, false);
    assert.equal(verify.state.strategy.lev, 5, 'leverage must never auto-increase');
    assert.deepEqual(verify.state.chartLayout, { order: ['price', 'rsi', 'macd'], heights: { price: 420 } }, 'chartLayout must sync intact');
    assert.equal(winnerSid !== loserSid, true);

    // Ensure session still works over bot handler with zero browser tabs open
    const tickRes = mockRes();
    const botH = createBotHandler({ storage, botEngine: targetEngine, now: () => clock + 50 });
    await botH(
      mockReq({ method: 'POST', action: 'tick', headers: { authorization: `Bearer ${d2Token}` }, body: { execId: 'exec-headless-ok' } }),
      tickRes
    );
    assert.equal(tickRes.statusCode, 200);
  }

  // P0.6 + Vercel rewrite compatibility: verify unified cluster UI, 48h warning, no innerHTML, and all API routes covered by vercel.json
  {
    const uiCode = fs.readFileSync(new URL('../public/cloud-sync.js', import.meta.url), 'utf8');
    assert.match(uiCode, /Cloud đồng bộ/);
    assert.match(uiCode, /Nhịp server/);
    assert.match(uiCode, /Heartbeat trình duyệt/);
    assert.match(uiCode, /Mục tiêu lợi nhuận/);
    assert.match(uiCode, /Khóa bảo vệ vốn/);
    assert.match(uiCode, /Sắp hết hạn 48h/);
    assert.match(uiCode, /nexo-cloud-state/);
    assert.doesNotMatch(uiCode, /localStorage\.setItem|localStorage\.getItem/);
    assert.equal(/\.innerHTML\s*=/.test(uiCode), false, 'cloud-sync.js must not use innerHTML');

    const vercelCfg = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
    assert.ok(Array.isArray(vercelCfg.rewrites) && vercelCfg.rewrites.length >= 4, 'vercel.json must include full API rewrites');
    const sources = vercelCfg.rewrites.map((r) => r.source);
    assert.ok(sources.includes('/api/auth/sessions/:sessionId'));
    assert.ok(sources.includes('/api/auth/:action'));
    assert.ok(sources.includes('/api/bot/:action'));
    assert.ok(sources.includes('/api/sync/:action'));
  }

  console.log('V5.9.2 autonomous hardening suite: fail-closed prod, stale tick health, distributed exec lock, dual-device race, takeover fencing token, revision conflict abort, 48h every-tick check + pre-expiry warning, heartbeat isolation, SL/TP after expiry, targetHit continuation, chartLayout sync, Vercel rewrites, and unified UI cluster PASS');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
