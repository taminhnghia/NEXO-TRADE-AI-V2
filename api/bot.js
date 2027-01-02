import { authenticateRequest, verifyCronSecret } from './_lib/auth.js';
import {
  APP_VERSION,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  computeBotExecutionHealth,
  diagnoseCapitalProtectionLock,
} from './_lib/constants.js';
import { createExecutionRouter } from './_lib/execution.js';
import { summarizeModeControl, switchExecutionMode } from './_lib/modeProfiles.js';
import { createBitgetDemoAdapter, readDemoOverview } from './_lib/bitgetAdapter.js';
import { getAction, readJsonBody, sendJson } from './_lib/http.js';
import { fetchOrderFlowSnapshot } from './_lib/market.js';
import { getRuntime, modeHttpResponse } from './_lib/runtime.js';
import { answerV8Copilot, buildV8IntelligenceSnapshot, scanV8MarketRadar } from './_lib/v8Intelligence.js';
import {
  analyzeFounderTradeHistory,
  buildCapitalShieldOverview,
  resolveSafetyFlags,
} from './_lib/capitalShield.js';
import {
  CMS_BLOCK_TYPES,
  DEFAULT_MEMBERSHIP_PLANS,
  EIGHT_CORE_PILLARS,
  EMERGENCY_CONTROLS_DEFAULT,
  ROLE_PERMISSIONS,
  buildAuditEntry,
  createDefaultCmsPages,
  createTreasurySnapshot,
  proposeCapitalAllocation,
  simulateCapitalGrowth,
} from './_lib/enterpriseCore.js';

export function createBotHandler(deps = {}) {
  return async function handler(req, res) {
    const runtime = deps.storage && deps.botEngine ? deps : getRuntime();
    const { storage, botEngine } = runtime;
    const executionRouter =
      deps.executionRouter ||
      runtime.executionRouter ||
      createExecutionRouter({ storage, nowFn: deps.now || Date.now });
    const action = (req._nexoAction || getAction(req, 'status')).toLowerCase();
    const now = deps.now ? deps.now() : Date.now();
    const readSchema = async () =>
      typeof storage.checkSchemaReadiness === 'function'
        ? storage.checkSchemaReadiness()
        : {
            ready: true,
            status: 'ready',
            backend: storage.getInfo?.()?.backend || 'unknown',
            missingTables: [],
            missingColumns: [],
            rlsIssues: [],
            requiredMigration: null,
            checkedAt: now,
          };

    // Public read-only adapter status (zero secrets or credentials ever exposed).
    if (req.method === 'GET' && action === 'exchange-status') {
      const status = executionRouter.getStatus();
      return sendJson(res, 200, {
        ok: true,
        version: APP_VERSION,
        exchange: {
          mode: status.mode,
          resolvedMode: status.resolvedMode,
          configured: Boolean(status.configured),
          apiVersion: status.apiVersion || null,
          accountType: status.accountType || null,
          connected: Boolean(status.lastConnectedAt),
          lastConnectedAt: status.lastConnectedAt || null,
          demoHeader: status.demoHeader || null,
          withdrawalAllowed: false,
          liveTradingEnabled: false,
          paperOnly: PAPER_ONLY,
        },
        serverNow: now,
      });
    }

    // Public read-only Bitget Market Order Flow (orderbook + fills).
    // Does not require DB or auth; never returns mock/fabricated data when Bitget fails.
    if (req.method === 'GET' && action === 'orderflow') {
      try {
        const symbol = String(req?.query?.symbol || 'ZECUSDT').toUpperCase();
        const orderFlowFn = deps.orderFlowProvider || fetchOrderFlowSnapshot;
        const snapshot = await orderFlowFn(symbol);
        return sendJson(res, 200, { ...snapshot, serverNow: now });
      } catch (err) {
        return sendJson(res, err?.status || 503, {
          ok: false,
          error: err?.code || 'MARKET_DATA_UNAVAILABLE',
          message: err?.message || 'Không tải được dữ liệu Order Flow thật từ Bitget.',
          observed: false,
          serverNow: now,
        });
      }
    }

    const body = await readJsonBody(req);

    try {
      await storage.init();
      const storageInfo = storage.getInfo();
      if (storageInfo.backend === 'neon-postgres' && !storageInfo.connected) {
        return sendJson(res, 503, {
          ok: false,
          error: 'DATABASE_UNAVAILABLE',
          message: storageInfo.warning || 'Mất kết nối Neon PostgreSQL.',
          version: APP_VERSION,
          executionHealth: computeBotExecutionHealth(null, now),
        });
      }

      if (req.method === 'GET' && action === 'mode-status') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const control = await storage.getModeControl();
        return sendJson(res, 200, { ok:true, ...summarizeModeControl(control, executionRouter.mode), paperOnly: true, liveTradingEnabled: false });
      }
      if (req.method === 'POST' && action === 'mode-switch') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const result = await switchExecutionMode({ storage, configuredMode: executionRouter.mode, targetMode: body.targetMode, confirm: body.confirm, expectedRevision: body.expectedRevision, now, ...(deps.modeSwitchAdapter ? {adapter: deps.modeSwitchAdapter} : {}) });
        return sendJson(res, result.ok ? 200 : result.status || 409, result);
      }

      // Independent read-only Demo inventory, even when the execution router is in Paper mode.
      if (req.method === 'GET' && action === 'demo-overview') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const overview = await readDemoOverview(deps.demoOverviewAdapter || createBitgetDemoAdapter(), now);
        return sendJson(res, 200, { ...overview, activeMode: executionRouter.mode, version: APP_VERSION });
      }

      // GET /api/bot?action=bitget-diagnostics — Authenticated read-only connectivity check (zero secrets, no orders)
      if (req.method === 'GET' && action === 'bitget-diagnostics') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const ws = await storage.getWorkspace();
        const symbol = String(req?.query?.symbol || ws.state.pair || 'ZECUSDT').toUpperCase();
        const diag = await executionRouter.getDiagnostics({ symbol, now });
        return sendJson(res, 200, {
          ...diag,
          version: APP_VERSION,
          paperOnly: PAPER_ONLY,
          liveTradingEnabled: LIVE_TRADING_ENABLED,
          serverNow: now,
        });
      }

      // GET /api/bot?action=risk-diagnostics — Read-only capital protection lock diagnosis & cron readiness
      if (req.method === 'GET' && action === 'risk-diagnostics') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const [ws, bot, schemaReadiness] = await Promise.all([
          storage.getWorkspace(),
          storage.getBotLock(),
          readSchema(),
        ]);
        const risk = diagnoseCapitalProtectionLock(ws.state, bot, now);
        const executionHealth = computeBotExecutionHealth(bot, now);
        const unknownOrders =
          schemaReadiness.ready && typeof storage.listUnknownOrders === 'function'
            ? await storage.listUnknownOrders({ mode: executionRouter.mode === 'bitget-demo' ? 'bitget-demo' : null, limit: 20 })
            : [];
        if (risk.locked) {
          const condUnknown = risk.recoveryConditions.find((c) => c.code === 'VERIFY_NO_UNKNOWN_ORDERS');
          if (condUnknown) condUnknown.met = schemaReadiness.ready && unknownOrders.length === 0;
          const condAuth = risk.recoveryConditions.find((c) => c.code === 'CHECK_AUTH_48H');
          if (condAuth) condAuth.met = !authCheck.meta.authExpired48h;
        }
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          risk,
          schemaReadiness,
          unknownOrderCount: unknownOrders.length,
          bot,
          executionHealth,
          cronReadiness: {
            runtimeMode: storageInfo.runtimeMode,
            endpoint: '/api/bot?action=tick',
            cronSecretConfigured: Boolean((process.env.CRON_SECRET || '').trim()),
            staleThresholdMs: executionHealth.staleThresholdMs,
            lastServerTickAt: executionHealth.lastServerTickAt,
            autoRestart: false,
          },
          auth: authCheck.meta,
          paperOnly: PAPER_ONLY,
          liveTradingEnabled: LIVE_TRADING_ENABLED,
          serverNow: now,
        });
      }

      // GET /api/bot?action=v8-intelligence — 12-agent cycle, 24-strategy summary, portfolio risk & runtime honesty
      if (req.method === 'GET' && action === 'v8-intelligence') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const [ws, bot] = await Promise.all([storage.getWorkspace(), storage.getBotLock()]);
        const symbol = req?.query?.symbol ? String(req.query.symbol).toUpperCase() : ws.state.pair;
        const frame = req?.query?.frame ? String(req.query.frame) : ws.state.frame;
        const snapshot = await buildV8IntelligenceSnapshot({
          workspaceState: ws.state,
          bot,
          runtimeMode: storageInfo.runtimeMode,
          bars: Array.isArray(deps.v8Bars) ? deps.v8Bars : null,
          marketProvider: deps.v8MarketProvider || null,
          symbol,
          frame,
          now,
        });
        return sendJson(res, 200, snapshot);
      }

      // GET /api/bot?action=v8-radar — On-demand public Bitget market opportunity radar (zero fabricated data)
      if (req.method === 'GET' && action === 'v8-radar') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const frame = req?.query?.frame ? String(req.query.frame) : '15m';
        const radar = await scanV8MarketRadar({
          frame,
          ...(deps.v8MarketProvider ? { marketProvider: deps.v8MarketProvider } : {}),
          now,
        });
        return sendJson(res, 200, radar);
      }

      // POST /api/bot?action=v8-copilot — Read-only deterministic Quantitative AI Copilot (zero execution authority)
      if (req.method === 'POST' && action === 'v8-copilot') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const [ws, bot] = await Promise.all([storage.getWorkspace(), storage.getBotLock()]);
        const ans = answerV8Copilot({
          query: typeof body.query === 'string' ? body.query.slice(0, 400) : '',
          lang: body.lang === 'en' ? 'en' : 'vi',
          workspaceState: ws.state,
          bot,
          bars: Array.isArray(deps.v8Bars) ? deps.v8Bars : [],
          now,
        });
        return sendJson(res, 200, ans);
      }

      // GET /api/bot?action=v10-overview — Consolidated 8-pillar Command Center snapshot
      if (req.method === 'GET' && action === 'v10-overview') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const [ws, bot, schemaReadiness] = await Promise.all([storage.getWorkspace(), storage.getBotLock(), readSchema()]);
        const flags = resolveSafetyFlags();
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          pillars: EIGHT_CORE_PILLARS,
          safetyFlags: flags,
          capitalShield: buildCapitalShieldOverview({ workspaceState: ws.state, bot, schemaReady: schemaReadiness.ready, now }),
          treasury: createTreasurySnapshot(),
          emergencyControls: EMERGENCY_CONTROLS_DEFAULT,
          membershipPlans: DEFAULT_MEMBERSHIP_PLANS,
          roles: Object.keys(ROLE_PERMISSIONS),
          runtimeHonesty: {
            runtimeMode: storageInfo.runtimeMode,
            liveTradingEnabled: false,
            paperOnly: PAPER_ONLY,
            noteVi: 'Tất cả cờ thương mại, giao dịch thật và chuyển vốn tự động đều đang KHÓA phía server.',
            noteEn: 'All commercial, live-trading, and auto-transfer flags are server-side LOCKED.',
          },
          serverNow: now,
        });
      }

      // GET /api/bot?action=v10-capital-shield — Capital Shield 360° 7-layer diagnostics & 5%+ daily research target
      if (req.method === 'GET' && action === 'v10-capital-shield') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const [ws, bot, schemaReadiness] = await Promise.all([storage.getWorkspace(), storage.getBotLock(), readSchema()]);
        return sendJson(res, 200, buildCapitalShieldOverview({
          workspaceState: ws.state,
          bot,
          profileId: String(req?.query?.profile || 'BALANCED'),
          schemaReady: schemaReadiness.ready,
          now,
        }));
      }

      // GET /api/bot?action=v10-treasury — Segregated 8-fund Corporate Treasury view (zero fake revenue)
      if (req.method === 'GET' && action === 'v10-treasury') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          flags: resolveSafetyFlags(),
          treasury: createTreasurySnapshot(),
          serverNow: now,
        });
      }

      // GET /api/bot?action=v10-cms — Dynamic Website CMS & page builder inventory
      if (req.method === 'GET' && action === 'v10-cms') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          blockTypes: CMS_BLOCK_TYPES,
          pages: createDefaultCmsPages(),
          serverNow: now,
        });
      }

      // POST /api/bot?action=v10-founder-lab — Analyze imported Bitget trade history (read-only research)
      if (req.method === 'POST' && action === 'v10-founder-lab') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const analysis = analyzeFounderTradeHistory(body.trades ?? body.csv ?? '', {
          referenceCapital: Number(body.referenceCapital || 100),
        });
        return sendJson(res, analysis.ok ? 200 : 400, { ...analysis, version: APP_VERSION, serverNow: now });
      }

      // POST /api/bot?action=v10-simulate — Capital Growth simulator (ADVERSE / BASE / FAVORABLE)
      if (req.method === 'POST' && action === 'v10-simulate') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const sim = simulateCapitalGrowth({
          initialCapital: Number(body.initialCapital ?? 1000),
          months: Number(body.months ?? 12),
          monthlySubRevenue: Number(body.monthlySubRevenue ?? 0),
          monthlyPerfFee: Number(body.monthlyPerfFee ?? 0),
          monthlyExpenses: Number(body.monthlyExpenses ?? 0),
          reinvestPct: Number(body.reinvestPct ?? 0),
          scenario: body.scenario || 'BASE',
        });
        return sendJson(res, 200, { ok: true, version: APP_VERSION, simulation: sim, serverNow: now });
      }

      // POST /api/bot?action=v10-allocation-propose — Maker-Checker capital allocation proposal (never auto-transfers!)
      if (req.method === 'POST' && action === 'v10-allocation-propose') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const proposal = proposeCapitalAllocation({
          netVerifiedCashFlow: Number(body.netVerifiedCashFlow ?? 0),
          taxDue: Number(body.taxDue ?? 0),
          operatingDue: Number(body.operatingDue ?? 0),
          refundReserveDue: Number(body.refundReserveDue ?? 0),
          emergencyReserveBalance: Number(body.emergencyReserveBalance ?? 0),
          minEmergencyReserve: Number(body.minEmergencyReserve ?? 0),
          ratios: body.ratios || { proprietaryTradingPct: 40, corporateReservePct: 30, businessGrowthPct: 30 },
          proposedBy: authCheck.session?.deviceLabel || 'owner',
          isAiActor: body.isAiActor === true,
          flags: resolveSafetyFlags(),
        });
        return sendJson(res, proposal.ok ? 200 : 400, { ...proposal, version: APP_VERSION, serverNow: now });
      }

      // POST /api/bot?action=v10-emergency-control — Independent corporate emergency switch (fresh auth + confirm required)
      if (req.method === 'POST' && action === 'v10-emergency-control') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        if (body.confirm !== true) {
          return sendJson(res, 400, { ok: false, error: 'EXPLICIT_CONFIRMATION_REQUIRED', message: 'Cần xác nhận rõ ràng (confirm: true) để thay đổi công tắc khẩn cấp doanh nghiệp.' });
        }
        const controlKey = String(body.control || '');
        if (!(controlKey in EMERGENCY_CONTROLS_DEFAULT)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_CONTROL', message: 'Công tắc khẩn cấp không hợp lệ.' });
        }
        const enabled = Boolean(body.enabled);
        const audit = buildAuditEntry({
          actor: authCheck.session?.deviceLabel || 'owner',
          role: 'SUPER_ADMIN',
          action: `EMERGENCY_CONTROL:${controlKey}`,
          target: controlKey,
          previousValue: { enabled: EMERGENCY_CONTROLS_DEFAULT[controlKey] },
          newValue: { enabled },
          reason: String(body.reason || 'Operator action'),
          now,
        });
        if (typeof storage.appendLog === 'function') {
          await storage.appendLog('EMERGENCY', `Corporate control: ${controlKey}=${enabled}`, audit.reason || 'manual', 'info', now).catch(() => {});
        }
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          control: controlKey,
          enabled,
          autoClosedPositions: false,
          audit,
          serverNow: now,
        });
      }

      // GET /api/bot — Status, lock metadata, and server execution health (allowed after 48h)
      if (req.method === 'GET' && action !== 'tick') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const [bot, ws, schemaReadiness] = await Promise.all([
          storage.getBotLock(),
          storage.getWorkspace(),
          readSchema(),
        ]);
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          bot,
          schemaReadiness,
          executionHealth: computeBotExecutionHealth(bot, now),
          risk: diagnoseCapitalProtectionLock(ws.state, bot, now),
          runtimeMode: storageInfo.runtimeMode,
          paperOnly: PAPER_ONLY,
          liveTradingEnabled: LIVE_TRADING_ENABLED,
          auth: authCheck.meta,
          serverNow: now,
        });
      }

      // POST/GET /api/bot?action=tick — Browser-independent distributed tick (CRON_SECRET Bearer OR authenticated session)
      if (action === 'tick' && (req.method === 'POST' || req.method === 'GET')) {
        const cronOk = verifyCronSecret(req);
        if (!cronOk) {
          const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
          if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        }
        const execId = body.execId || req?.headers?.['x-nexo-exec-id'] || null;
        const tickRes = await botEngine.runTick({
          now,
          reason: cronOk ? 'EXTERNAL_CRON' : 'MANUAL_TICK',
          execId: execId ? String(execId).slice(0, 100) : null,
        });
        const httpStatus = tickRes.status || (tickRes.ok ? 200 : 503);
        return sendJson(res, httpStatus, tickRes);
      }

      if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Phương thức không được hỗ trợ.' });
      }

      // POST /api/bot?action=reconcile — Read-only reconciliation preview against exchange adapter
      if (req.method === 'POST' && action === 'reconcile') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const ws = await storage.getWorkspace();
        const symbol = body.symbol ? String(body.symbol).toUpperCase() : ws.state.pair;
        const report = await executionRouter.reconcile(ws.state, symbol, now);
        const recCount = report.recovery?.recovered || 0;
        const mismatchCount = Array.isArray(report.mismatches) ? report.mismatches.length : 0;
        const unknownCount = Array.isArray(report.unknownOrders) ? report.unknownOrders.length : 0;
        const orphanCount = Array.isArray(report.orphanPositions) ? report.orphanPositions.length : 0;
        const dupCount = Array.isArray(report.duplicateOrders) ? report.duplicateOrders.length : 0;
        if ((recCount > 0 || mismatchCount > 0 || unknownCount > 0 || orphanCount > 0 || dupCount > 0) && typeof storage.appendLog === 'function') {
          await storage.appendLog(
            'RECONCILE',
            report.synced ? 'Đối soát & khôi phục lệnh thành công' : 'Phát hiện lệch đối soát sàn',
            `${symbol} · khôi phục=${recCount} · lệch=${mismatchCount} · mồ côi=${orphanCount} · trùng=${dupCount} · unknown=${unknownCount}`,
            report.synced ? 'good' : 'bad',
            now
          ).catch(() => {});
        }
        return sendJson(res, 200, {
          ...report,
          version: APP_VERSION,
          paperOnly: PAPER_ONLY,
          liveTradingEnabled: LIVE_TRADING_ENABLED,
          serverNow: now,
        });
      }

      // POST /api/bot?action=demo-order-test — Explicitly confirmed minimum-size Demo order lifecycle test (<48h auth required)
      if (req.method === 'POST' && action === 'demo-order-test') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const schema = await readSchema();
        if (!schema.ready) {
          const detail = [...(schema.missingTables || []), ...(schema.missingColumns || []), ...(schema.rlsIssues || [])].join(', ');
          return sendJson(res, 503, {
            ok: false,
            error: 'DB_SCHEMA_MISSING',
            message: `Schema Neon chưa đầy đủ (${detail || 'thiếu bảng'}). Hãy chạy ${schema.requiredMigration || 'neon/005_v621_consolidated_idempotent.sql'}.`,
            schemaReadiness: schema,
            serverNow: now,
          });
        }
        const control = typeof storage.getModeControl === 'function' ? await storage.getModeControl() : null;
        if (control?.supported && !control.activeMode && executionRouter.mode === 'bitget-demo') return sendJson(res,409,{ok:false,error:'MODE_PROFILE_REQUIRED',message:'Hãy chọn hồ sơ Paper hoặc Bitget Demo trong Tài khoản trước khi mở lệnh.'});
        if (control?.activeMode && body.expectedMode !== executionRouter.mode) return sendJson(res,409,{ok:false,error:'MODE_CHANGED',message:'Chế độ đã thay đổi; hãy làm mới.'});
        const ws = await storage.getWorkspace();
        const symbol = String(body.symbol || ws.state.pair || 'ZECUSDT').toUpperCase();
        const testRes = await executionRouter.runMinSizeDemoTest({
          symbol,
          side: body.side === 'sell' || body.side === -1 ? 'sell' : 'buy',
          leverage: Number(body.leverage ?? ws.state.strategy?.lev ?? 5),
          marginMode: body.marginMode === 'cross' ? 'cross' : 'isolated',
          stopLoss: body.stopLoss != null ? Number(body.stopLoss) : null,
          takeProfit: body.takeProfit != null ? Number(body.takeProfit) : null,
          refPrice: body.refPrice != null ? Number(body.refPrice) : (ws.state.botMeta?.lastPrice || null),
          confirm: body.confirm === true,
          confirmText: typeof body.confirmText === 'string' ? body.confirmText : '',
          clientOid: typeof body.clientOid === 'string' ? body.clientOid : null,
          workspaceState: ws.state,
          now,
        });
        if (typeof storage.appendLog === 'function' && testRes.error !== 'EXPLICIT_CONFIRMATION_REQUIRED') {
          await storage.appendLog(
            'DEMO_TEST',
            testRes.ok ? 'Hoàn tất thử lệnh Demo tối thiểu' : 'Thử lệnh Demo tối thiểu chưa hoàn tất',
            `${symbol} · ${testRes.error || testRes.entryClientOid || 'ok'}`,
            testRes.ok ? 'good' : 'bad',
            now
          ).catch(() => {});
        }
        return sendJson(res, testRes.ok ? 200 : (testRes.status || 400), {
          ...testRes,
          version: APP_VERSION,
          paperOnly: PAPER_ONLY,
          liveTradingEnabled: LIVE_TRADING_ENABLED,
          serverNow: now,
        });
      }

      const mapped = action.toUpperCase();
      const isEmergencyStop = mapped === 'EMERGENCY_STOP' || mapped === 'EMERGENCY-STOP';
      if (!isEmergencyStop && !['START', 'RESUME', 'PAUSE', 'STOP', 'HEARTBEAT', 'TAKEOVER'].includes(mapped)) {
        return sendJson(res, 400, { error: 'INVALID_ACTION', message: 'Thao tác BOT không hợp lệ.' });
      }

      // Starting/resuming/taking over BOT requires fresh <48h authentication!
      // Pausing, stopping, emergency stop, and client presence heartbeat remain allowed after 48h (and never extend 48h auth).
      const allowExpired = isEmergencyStop || mapped === 'PAUSE' || mapped === 'STOP' || mapped === 'HEARTBEAT';
      const authCheck = await authenticateRequest(req, storage, { allowExpired, now });
      if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);

      if (mapped === 'START' || mapped === 'RESUME' || mapped === 'TAKEOVER') {
        const control = typeof storage.getModeControl === 'function' ? await storage.getModeControl() : null;
        if (control?.supported && !control.activeMode && executionRouter.mode === 'bitget-demo') return sendJson(res,409,{ok:false,error:'MODE_PROFILE_REQUIRED',message:'Hãy chọn hồ sơ Paper hoặc Bitget Demo trong Tài khoản trước khi mở lệnh.'});
        if (control?.activeMode && body.expectedMode !== executionRouter.mode) return sendJson(res,409,{ok:false,error:'MODE_CHANGED',message:'Chế độ đã thay đổi; hãy làm mới.'});
        const schema = await readSchema();
        if (!schema.ready) {
          const detail = [...(schema.missingTables || []), ...(schema.missingColumns || []), ...(schema.rlsIssues || [])].join(', ');
          return sendJson(res, 503, {
            ok: false,
            error: 'DB_SCHEMA_MISSING',
            message: `Schema Neon chưa đầy đủ (${detail || 'thiếu bảng'}). Chưa cho phép khởi động BOT — hãy chạy ${schema.requiredMigration || 'neon/005_v621_consolidated_idempotent.sql'}.`,
            schemaReadiness: schema,
            serverNow: now,
          });
        }
      }

      const actionId = body.actionId ? String(body.actionId).slice(0, 100) : null;
      const force = isEmergencyStop || body.force === true;

      const result = await storage.applyBotAction({
        action: isEmergencyStop ? 'STOP' : mapped,
        sessionId: authCheck.session.sessionId,
        deviceLabel: authCheck.session.deviceLabel,
        actionId,
        force,
        now,
      });

      if (!result.ok) {
        return sendJson(res, result.status || 409, {
          ok: false,
          error: result.error,
          message: result.message,
          bot: result.bot,
          executionHealth: computeBotExecutionHealth(result.bot, now),
          serverNow: now,
        });
      }

      if (!result.idempotent && mapped !== 'HEARTBEAT') {
        const labelMap = {
          START: 'Bắt đầu BOT (ONE BOT – ONE SESSION)',
          RESUME: 'Tiếp tục BOT',
          PAUSE: 'Tạm dừng BOT',
          STOP: 'Dừng BOT & giải phóng khóa',
          EMERGENCY_STOP: 'EMERGENCY STOP — dừng khẩn cấp & hủy nhịp tick',
          TAKEOVER: force ? 'Tiếp quản khóa BOT bắt buộc' : 'Tiếp quản khóa BOT đã hết hạn',
        };
        await storage.appendLog(
          'LOCK',
          (isEmergencyStop ? labelMap.EMERGENCY_STOP : labelMap[mapped]) || mapped,
          `${authCheck.session.deviceLabel}${force ? ' · force' : ''} · fence #${result.bot.fencingToken}`,
          isEmergencyStop ? 'bad' : mapped === 'STOP' || mapped === 'PAUSE' ? 'info' : 'good',
          now
        );
      }

      return sendJson(res, 200, {
        ok: true,
        idempotent: !!result.idempotent,
        bot: result.bot,
        executionHealth: computeBotExecutionHealth(result.bot, now),
        runtimeMode: storageInfo.runtimeMode,
        paperOnly: PAPER_ONLY,
        liveTradingEnabled: LIVE_TRADING_ENABLED,
        serverNow: now,
      });
    } catch (err) {
      if (err?.code === '42P01') {
        return sendJson(res, 503, {
          ok: false,
          error: 'DB_SCHEMA_MISSING',
          message: 'Thiếu bảng dữ liệu trên Neon PostgreSQL. Hãy chạy neon/005_v621_consolidated_idempotent.sql.',
          requiredMigration: 'neon/005_v621_consolidated_idempotent.sql',
          serverNow: now,
        });
      }
      return sendJson(res, err?.status || 503, {
        ok: false,
        error: err?.code || 'DATABASE_UNAVAILABLE',
        message: err?.message || 'Lỗi kết nối database hoặc xử lý BOT.',
        serverNow: now,
      });
    }
  };
}

export default async function modeAwareBot(req, res) {
  const action = (req._nexoAction || getAction(req, 'status')).toLowerCase();
  if (req.method === 'GET' && action === 'orderflow') return createBotHandler()(req,res);
  const bypass = ['stop','pause','emergency-stop','emergency_stop','v8-copilot','v10-founder-lab','v10-simulate','v10-allocation-propose'].includes(action);
  const mutation = (req.method === 'POST' || action === 'tick') && !bypass;
  try {
    if (mutation && !(action === 'tick' && verifyCronSecret(req))) {
      const auth = await authenticateRequest(req, getRuntime().storage, { allowExpired: true });
      if (!auth.ok) return sendJson(res,auth.status,auth);
    }
    const result = await modeHttpResponse({ mutation }, (runtime, captured) => createBotHandler(runtime)(req,captured), res);
    if (result?.modeBusy) return sendJson(res, result.status, result);
  } catch (err) {
    if (!res.headersSent) return sendJson(res, err?.status || 503, { ok:false,error:err?.code || 'MODE_RUNTIME_UNAVAILABLE',message:'Không xác minh được trạng thái thực thi Cloud.' });
  }
}
