import { authenticateRequest } from './_lib/auth.js';
import {
  APP_VERSION,
  positionExecutionMode,
  pendingExecutionMode,
  hasForeignExecutionExposure,
  hasDemoExposure,
  ALLOWED_SYMBOLS,
  ALLOWED_FRAMES,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  computeBotExecutionHealth,
} from './_lib/constants.js';
import { buildDailyReport } from './_lib/dailyReport.js';
import { createExecutionRouter } from './_lib/execution.js';
import { getAction, readJsonBody, sendJson } from './_lib/http.js';
import { getRuntime, modeHttpResponse } from './_lib/runtime.js';
import { executeSafeReversePosition } from './_lib/v8Intelligence.js';

export function createSyncHandler(deps = {}) {
  return async function handler(req, res) {
    const runtime = deps.storage ? deps : getRuntime();
    const { storage } = runtime;
    const executionRouter =
      deps.executionRouter ||
      runtime.executionRouter ||
      createExecutionRouter({ mode: 'paper', storage, nowFn: deps.now || Date.now });
    const isDemoExecution = executionRouter.mode === 'bitget-demo';
    const action = req._nexoAction || getAction(req, 'state');
    const body = await readJsonBody(req);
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

    try {
      await storage.init();
      const storageInfo = storage.getInfo();
      if (storageInfo.backend === 'neon-postgres' && !storageInfo.connected) {
        return sendJson(res, 503, {
          ok: false,
          error: 'DATABASE_UNAVAILABLE',
          message: storageInfo.warning || 'Mất kết nối Neon PostgreSQL.',
          version: APP_VERSION,
        });
      }

      // GET /api/sync?action=daily-report — 24h performance & risk summary
      if (req.method === 'GET' && action === 'daily-report') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const [workspace, bot] = await Promise.all([storage.getWorkspace(), storage.getBotLock()]);
        return sendJson(res, 200, {
          ...buildDailyReport(workspace.state, bot, now),
          version: APP_VERSION,
          serverNow: now,
        });
      }

      // GET /api/sync — Read synced Desktop/Mobile workspace (allowed even after 48h for risk monitoring)
      if (req.method === 'GET') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);

        const [workspace, bot, logs, sessions, schemaReadiness] = await Promise.all([
          storage.getWorkspace(),
          storage.getBotLock(),
          storage.listLogs(40),
          storage.listSessions(true),
          readSchema(),
        ]);
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          paperOnly: PAPER_ONLY,
          liveTradingEnabled: LIVE_TRADING_ENABLED,
          storage: storageInfo,
          schemaReadiness,
          auth: authCheck.meta,
          workspace,
          bot,
          executionHealth: computeBotExecutionHealth(bot, now),
          logs,
          sessions,
          serverNow: now,
        });
      }

      // Check the selected mode AND revision before any exchange call.
      if (typeof storage.getModeControl === 'function') {
        const control = await storage.getModeControl();
        if (control.supported && !control.activeMode && executionRouter.mode === 'bitget-demo' && action === 'place-chart-order') return sendJson(res,409,{ok:false,error:'MODE_PROFILE_REQUIRED',message:'Hãy chọn hồ sơ Paper hoặc Bitget Demo trong Tài khoản trước khi mở lệnh.'});
        if (control.activeMode) {
          if (req.method === 'PUT' || action === 'import-legacy') return sendJson(res,409,{ok:false,error:'PROFILE_SERVER_MANAGED',message:'Hồ sơ chế độ chỉ được ghi qua thao tác Cloud chuyên biệt.'});
          const current = await storage.getWorkspace();
          if (body.expectedMode !== executionRouter.mode || body.expectedRevision !== current.revision) return sendJson(res,409,{ok:false,error:'MODE_OR_REVISION_CHANGED',message:'Chế độ hoặc dữ liệu Cloud đã đổi. Hãy đồng bộ lại trước khi thao tác.'});
        }
      }

      // POST /api/sync?action=import-legacy — Non-destructive idempotent import of V5.8.4 localStorage journal
      if (req.method === 'POST' && action === 'import-legacy') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const legacy = body.legacy || body.state || null;
        if (!legacy || typeof legacy !== 'object') {
          return sendJson(res, 400, { error: 'INVALID_LEGACY_PAYLOAD', message: 'Thiếu dữ liệu nhật ký cục bộ cần nhập.' });
        }
        const result = await storage.importLegacyWorkspace(legacy, { now });
        if (!result.ok) {
          return sendJson(res, result.status || 409, result);
        }
        return sendJson(res, 200, {
          ok: true,
          addedEvents: result.addedEvents,
          preservedCloud: result.preservedCloud,
          workspace: result.workspace,
          serverNow: now,
        });
      }

      // PUT /api/sync — Save synced state with optimistic concurrency revision check
      if (req.method === 'PUT') {
        const isRiskOnly = body.riskOnly === true;
        const authCheck = await authenticateRequest(req, storage, { allowExpired: isRiskOnly, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        if (!body.state || typeof body.state !== 'object') {
          return sendJson(res, 400, { error: 'INVALID_STATE', message: 'Thiếu dữ liệu trạng thái cần đồng bộ.' });
        }
        const expectedRevision =
          body.expectedRevision !== undefined && body.expectedRevision !== null
            ? Number(body.expectedRevision)
            : null;
        if (expectedRevision !== null && !Number.isFinite(expectedRevision)) {
          return sendJson(res, 400, { error: 'INVALID_REVISION', message: 'Revision không hợp lệ.' });
        }

        // The browser must never create or erase exchange exposure via a generic workspace overwrite.
        const currentWorkspace = await storage.getWorkspace();
        if (hasDemoExposure(currentWorkspace.state) || hasDemoExposure(body.state)) {
          return sendJson(res, 409, { ok: false, error: 'DEMO_WORKSPACE_SERVER_MANAGED', message: 'Vị thế/lệnh Bitget Demo chỉ được cập nhật bởi API giao dịch chuyên biệt. Đồng bộ lại Cloud.' });
        }

        // After 48h, only allow closing or tightening SL/TP on existing positions.
        if (authCheck.meta.authExpired48h && isRiskOnly) {
          const current = await storage.getWorkspace();
          const nextPos = body.state.positions || {};
          if (
            (nextPos.Bot && !current.state.positions.Bot) ||
            (nextPos['Thủ công'] && !current.state.positions['Thủ công'])
          ) {
            return sendJson(res, 403, {
              error: 'REAUTH_REQUIRED_48H',
              message: 'Phiên xác thực đã quá 48 giờ — không thể mở vị thế mới.',
            });
          }
        }

        const saved = await storage.saveWorkspace(body.state, { expectedRevision: expectedRevision ?? currentWorkspace.revision, now });
        if (!saved.ok) {
          return sendJson(res, saved.status || 409, saved);
        }
        return sendJson(res, 200, {
          ok: true,
          workspace: saved.workspace,
          serverNow: now,
        });
      }

      // Save settings only; never accept a client-provided account balance, positions or journal.
      if (req.method === 'POST' && action === 'strategy-settings') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const input = body.strategy;
        const ws = await storage.getWorkspace();
        const bot = await storage.getBotLock();
        if (bot.state !== 'STOPPED' || Object.values(ws.state.positions || {}).some(Boolean)) {
          return sendJson(res, 409, { ok: false, error: 'SETTINGS_LOCKED', message: 'Dừng BOT và đóng vị thế trước khi đổi cấu hình.' });
        }
        if (!input || !ALLOWED_SYMBOLS.includes(input.pair) || !ALLOWED_FRAMES.includes(input.frame) || !['isolated', 'cross'].includes(input.marginMode)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_STRATEGY', message: 'Cặp, khung hoặc chế độ ký quỹ không hợp lệ.' });
        }
        const strategy = { pair: input.pair, frame: input.frame, marginMode: input.marginMode };
        const ranges = { margin: [1, ws.state.base], lev: [1, 30], fee: [0, .005], tp: [.002, .03], sl: [.002, .03], risk: [.5, 10], target: [.1, 30], early: [5, 50], peak: [5, 50], recover: [1, 20], maxHold: [0, 240] };
        for (const [key, [min, max]] of Object.entries(ranges)) {
          const value = input[key];
          if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
            return sendJson(res, 400, { ok: false, error: 'INVALID_STRATEGY', message: 'Thông số không hợp lệ: ' + key });
          }
          strategy[key] = value;
        }
        if (strategy.tp <= strategy.fee * 2 || !Number.isInteger(body.expectedRevision)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_STRATEGY', message: 'TP phải lớn hơn phí hai chiều và revision phải hợp lệ.' });
        }
        const next = { ...ws.state, pair: strategy.pair, frame: strategy.frame, marginMode: strategy.marginMode, strategy };
        if (next.pair !== ws.state.pair || next.frame !== ws.state.frame) {
          next.botMeta = { ...ws.state.botMeta, lastBar: 0, lastSignal: 0, pending: 0, signalSide: 0, lastPrice: null, lastQuoteAt: null };
        }
        const saved = await storage.saveWorkspace(next, { expectedRevision: body.expectedRevision, now });
        if (!saved.ok) return sendJson(res, saved.status || 409, saved);
        return sendJson(res, 200, { ok: true, workspace: saved.workspace, serverNow: now });
      }

      // POST /api/sync?action=guardian-settings — Configure AI Position Guardian mode (hedge defaults OFF)
      if (req.method === 'POST' && action === 'guardian-settings') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const mode = ['manual', 'advisory', 'auto'].includes(body.mode) ? body.mode : null;
        if (!mode) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_GUARDIAN_MODE', message: 'Chế độ AI Position Guardian không hợp lệ.' });
        }
        if (authCheck.meta.authExpired48h && mode === 'auto') {
          return sendJson(res, 403, { ok: false, error: 'REAUTH_REQUIRED_48H', message: 'Cần xác thực lại 48h để bật chế độ tự động.' });
        }
        const ws = await storage.getWorkspace();
        const nextState = structuredClone(ws.state);
        nextState.guardian = {
          mode,
          // Hedging remains OFF unless user explicitly passes acknowledgeHedgeResearch: true
          hedgeEnabled: body.hedgeEnabled === true && body.acknowledgeHedgeResearch === true,
        };
        const saved = await storage.saveWorkspace(nextState, { expectedRevision: ws.revision, now });
        if (!saved.ok) return sendJson(res, saved.status || 409, saved);
        await storage.appendLog(
          'GUARDIAN',
          'Cập nhật AI Position Guardian',
          `Chế độ: ${mode} · Hedging: ${nextState.guardian.hedgeEnabled ? 'ON (paper)' : 'OFF'}`,
          'info',
          now
        );
        return sendJson(res, 200, { ok: true, guardian: nextState.guardian, workspace: saved.workspace, serverNow: now });
      }

      // POST /api/sync?action=adjust-protection — Interactive Chart drag TP/SL (strictly enforces capital protection & no-loosen after 48h)
      if (req.method === 'POST' && action === 'adjust-protection') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const source = ['Bot', 'Thủ công', 'Hedge'].includes(body.source) ? body.source : 'Thủ công';
        const nextStop = body.stop != null ? Number(body.stop) : null;
        const nextTarget = body.target != null ? Number(body.target) : null;
        if (nextStop !== null && (!Number.isFinite(nextStop) || nextStop <= 0)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_STOP', message: 'Mức SL không hợp lệ.' });
        }
        if (nextTarget !== null && (!Number.isFinite(nextTarget) || nextTarget <= 0)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_TARGET', message: 'Mức TP không hợp lệ.' });
        }
        const ws = await storage.getWorkspace();
        const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
        const pos = ws.state.positions?.[source];
        if (!pos) {
          return sendJson(res, 404, { ok: false, error: 'POSITION_NOT_FOUND', message: `Không có vị thế ${source} đang mở.` });
        }
        const side = pos.side;
        const curStop = Number(pos.stop);
        const curPrice = Number(body.currentPrice || ws.state.botMeta?.lastPrice || pos.entry);

        if (nextStop !== null) {
          // Validate SL direction vs market price
          if (side * (curPrice - nextStop) <= 0) {
            return sendJson(res, 400, { ok: false, error: 'STOP_WRONG_SIDE', message: side === 1 ? 'SL LONG phải thấp hơn giá hiện tại.' : 'SL SHORT phải cao hơn giá hiện tại.' });
          }
          // After 48h expiry, strictly disallow loosening stop loss!
          if (authCheck.meta.authExpired48h && side * (nextStop - curStop) < 0) {
            return sendJson(res, 403, { ok: false, error: 'REAUTH_REQUIRED_48H', message: 'Quá hạn 48h: chỉ được siết chặt SL, không được nới lỏng.' });
          }
          // Never allow SL adjustment to exceed configured session capital protection limit
          const fee = Number(pos.cfg?.fee ?? 0.0006);
          const slLossUsdt = Math.max(0, side * (pos.entry - nextStop) * pos.qty) + pos.qty * curPrice * fee * 2;
          const maxRiskPct = Number(pos.cfg?.risk ?? ws.state.strategy?.risk ?? 2);
          const maxRiskUsdt = Number(ws.state.base || 100) * (maxRiskPct / 100);
          if (source === 'Bot' && slLossUsdt > maxRiskUsdt * 1.05 && side * (nextStop - curStop) < 0) {
            return sendJson(res, 400, {
              ok: false,
              error: 'CAPITAL_PROTECTION_EXCEEDED',
              message: `Điều chỉnh SL vượt giới hạn bảo vệ vốn (${slLossUsdt.toFixed(2)} > ${maxRiskUsdt.toFixed(2)} USDT).`,
            });
          }
        }
        if (nextTarget !== null && side * (nextTarget - curPrice) <= 0) {
          return sendJson(res, 400, { ok: false, error: 'TARGET_WRONG_SIDE', message: side === 1 ? 'TP LONG phải cao hơn giá hiện tại.' : 'TP SHORT phải thấp hơn giá hiện tại.' });
        }

        const nextState = structuredClone(ws.state);
        const targetPos = nextState.positions[source];
        if (nextStop !== null) {
          targetPos.stop = nextStop;
          targetPos.stopType =
            side * (nextStop - targetPos.entry) > targetPos.entry * (Number(targetPos.cfg?.fee || 0.0006) * 2)
              ? 'TRAILING'
              : side * (nextStop - targetPos.entry) >= 0
                ? 'BREAK_EVEN'
                : 'HARD_STOP';
        }
        if (nextTarget !== null) {
          targetPos.cfg.manualProtection = {
            stop: nextStop !== null ? nextStop : targetPos.stop,
            target: nextTarget,
          };
        } else if (nextStop !== null && targetPos.cfg.manualProtection) {
          targetPos.cfg.manualProtection.stop = nextStop;
        }
        nextState.logs.unshift({
          ts: now,
          session: nextState.session,
          cycle: targetPos.id,
          source,
          symbol: nextState.pair,
          leverage: targetPos.cfg.lev,
          marginLimit: targetPos.cfg.margin,
          marginMode: targetPos.cfg.mode,
          event: nextStop !== null && targetPos.stopType === 'BREAK_EVEN'
            ? 'BREAK-EVEN STOP'
            : nextStop !== null && targetPos.stopType === 'TRAILING'
              ? 'TRAILING STOP'
              : 'HARD STOP',
          side: side === 1 ? 'LONG' : 'SHORT',
          price: curPrice,
          qty: 0,
          fee: 0,
          pl: 0,
          reason: `Chỉnh trực tiếp trên biểu đồ: SL=${Number(targetPos.stop).toFixed(4)}${nextTarget !== null ? ` · TP=${Number(nextTarget).toFixed(4)}` : ''}`,
        });
        if (nextState.logs.length > 5000) nextState.logs.length = 5000;

        const saved = await storage.saveWorkspace(nextState, { expectedRevision, now });
        if (!saved.ok) return sendJson(res, saved.status || 409, saved);
        await storage.appendLog('CHART_TRADE', `Cập nhật SL/TP (${source})`, `SL ${Number(targetPos.stop).toFixed(4)}${nextTarget !== null ? ` / TP ${Number(nextTarget).toFixed(4)}` : ''}`, 'info', now);
        return sendJson(res, 200, { ok: true, workspace: saved.workspace, position: saved.workspace.state.positions[source], serverNow: now });
      }

      const normalizeCloseId = (raw) => {
        if (typeof raw !== 'string') return '';
        const v = raw.trim();
        return v.length > 0 && v.length <= 80 ? v : '';
      };

      const recordCloseId = (state, closeId) => {
        if (!closeId) return;
        const list = Array.isArray(state.processedCloseIds) ? [...state.processedCloseIds] : [];
        if (!list.includes(closeId)) list.push(closeId);
        state.processedCloseIds = list.slice(-200);
      };

      const applyReduceOnlyClose = (nextState, source, rawQty, execPrice, reasonText) => {
        const p = nextState.positions?.[source];
        if (!p) return null;
        const clampedQty = Math.min(Math.max(0, rawQty), p.qty);
        if (!(clampedQty > 0)) return null;
        const closedFull = clampedQty >= p.qty - 1e-9 || p.qty - clampedQty < 1e-9;
        const qty = closedFull ? p.qty : clampedQty;
        const feeRate = Number(p.cfg?.fee ?? 0.0006);
        const fee = execPrice * qty * feeRate;
        const pl = (execPrice - p.entry) * qty * p.side - fee;
        const releasedMargin = closedFull ? p.margin : p.margin * (qty / p.qty);
        const remainingQty = closedFull ? 0 : Math.max(0, p.qty - qty);

        nextState.cash += pl;
        p.real += pl;
        p.margin = closedFull ? 0 : Math.max(0, p.margin - releasedMargin);
        p.qty = remainingQty;
        p.protectedQty = remainingQty;

        const ev = closedFull ? 'MANUAL CLOSE' : 'PARTIAL CLOSE';
        nextState.logs.unshift({
          ts: now,
          session: nextState.session,
          cycle: p.id,
          source,
          symbol: nextState.pair,
          leverage: p.cfg.lev,
          marginLimit: p.cfg.margin,
          marginMode: p.cfg.mode,
          event: ev,
          side: p.side === 1 ? 'LONG' : 'SHORT',
          price: execPrice,
          qty,
          fee,
          pl,
          reason: String(reasonText || (closedFull ? 'Đóng toàn bộ (Reduce-Only)' : 'Đóng một phần (Reduce-Only)')).slice(0, 220),
        });
        if (nextState.logs.length > 5000) nextState.logs.length = 5000;

        if (!Array.isArray(nextState.pendingCloseOrders)) nextState.pendingCloseOrders = [];
        if (closedFull) {
          nextState.closed += 1;
          if (p.real > 0) nextState.wins += 1;
          nextState.positions[source] = null;
          nextState.pendingCloseOrders = nextState.pendingCloseOrders.filter((o) => o.source !== source);
        } else {
          // Strict reduce-only: shrink any pending limit-close orders for this source to remainingQty.
          nextState.pendingCloseOrders = nextState.pendingCloseOrders
            .map((o) => (o.source === source ? { ...o, qty: Math.min(o.qty, remainingQty) } : o))
            .filter((o) => o.qty > 1e-9);
        }

        return { source, event: ev, qty, fee, realizedPnl: pl, releasedMargin, remainingQty, closedFull, side: p.side };
      };

      // POST /api/sync?action=partial-close — Hardened Reduce-Only full or partial close (ratio or custom qty)
      if (req.method === 'POST' && action === 'partial-close') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        if (body.reduceOnly === false) {
          return sendJson(res, 400, { ok: false, error: 'REDUCE_ONLY_REQUIRED', message: 'Lệnh đóng bắt buộc bật chế độ Reduce-Only để không đảo chiều vị thế.' });
        }
        const source = ['Bot', 'Thủ công', 'Hedge'].includes(body.source) ? body.source : 'Thủ công';
        const execPrice = Number(body.price);
        if (!Number.isFinite(execPrice) || execPrice <= 0) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_PRICE', message: 'Thiếu giá khớp hợp lệ.' });
        }
        const closeId = normalizeCloseId(body.closeId);
        const ws = await storage.getWorkspace();
        if (closeId && Array.isArray(ws.state.processedCloseIds) && ws.state.processedCloseIds.includes(closeId)) {
          const curPos = ws.state.positions?.[source] || null;
          return sendJson(res, 200, {
            ok: true,
            idempotent: true,
            reduceOnly: true,
            workspace: ws,
            realizedPnl: 0,
            fee: 0,
            releasedMargin: 0,
            remainingQty: curPos ? curPos.qty : 0,
            closedFull: !curPos,
            serverNow: now,
          });
        }
        const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
        const pos = ws.state.positions?.[source];
        if (!pos) {
          return sendJson(res, 404, { ok: false, error: 'POSITION_NOT_FOUND', message: `Không có vị thế ${source} đang mở.` });
        }
        const hasCustomQty = body.qty !== undefined && body.qty !== null && body.qty !== '';
        let requestedQty = 0;
        if (hasCustomQty) {
          const parsedQty = Number(body.qty);
          if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
            return sendJson(res, 400, { ok: false, error: 'INVALID_QTY', message: 'Khối lượng đóng phải lớn hơn 0.' });
          }
          // Strict Reduce-Only clamp: never exceed open position size.
          requestedQty = Math.min(parsedQty, pos.qty);
        } else {
          const ratio = Number(body.ratio ?? 1);
          if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
            return sendJson(res, 400, { ok: false, error: 'INVALID_RATIO', message: 'Tỷ lệ đóng phải trong (0, 1].' });
          }
          requestedQty = ratio >= 0.9999 ? pos.qty : pos.qty * ratio;
        }

        const nextState = structuredClone(ws.state);
        const pctLabel = Math.round((Math.min(requestedQty, pos.qty) / pos.qty) * 100);
        let fillPrice = execPrice;
        let fillQty = requestedQty;
        let execMeta = null;
        if (positionExecutionMode(pos) === 'bitget-demo' && !isDemoExecution) {
          return sendJson(res, 409, { ok: false, error: 'DEMO_MODE_REQUIRED_FOR_CLOSE', message: 'Vị thế thuộc Bitget Demo. Không được đóng giả trong Paper; giữ nguyên vị thế để đối soát với sàn.' });
        }
        if (isDemoExecution && positionExecutionMode(pos) === 'bitget-demo') {
          const exitCid = (closeId || `nmc_${source === 'Bot' ? 'B' : 'M'}_${ws.revision}_${pos.id}_${Math.round(requestedQty * 1e5)}`).slice(0, 64);
          const execRes = await executionRouter.executeExit({
            symbol: ws.state.pair,
            side: pos.side,
            qty: requestedQty,
            orderType: 'market',
            clientOid: exitCid,
            source,
            now,
          });
          if (!execRes.ok) {
            return sendJson(res, execRes.status || (execRes.unknownOrder ? 504 : 502), {
              ok: false,
              error: execRes.unknownOrder ? 'ORDER_UNKNOWN_RECOVERY_REQUIRED' : (execRes.error || 'EXIT_FAILED'),
              message: execRes.message || 'Đóng vị thế trên Bitget Demo thất bại — giữ nguyên vị thế bảo vệ.',
              unknownOrder: Boolean(execRes.unknownOrder),
              requiresRecovery: true,
              reduceOnly: true,
              clientOid: exitCid,
              serverNow: now,
            });
          }
          if (Number.isFinite(Number(execRes.avgPrice)) && Number(execRes.avgPrice) > 0) {
            fillPrice = Number(execRes.avgPrice);
          }
          if (Number.isFinite(Number(execRes.filledQty)) && Number(execRes.filledQty) > 0) {
            fillQty = Math.min(Number(execRes.filledQty), pos.qty);
          }
          execMeta = {
            mode: execRes.mode,
            orderId: execRes.orderId || null,
            clientOid: execRes.clientOid || exitCid,
            status: execRes.status || 'FILLED',
            recovered: Boolean(execRes.recovered),
          };
        }
        const result = applyReduceOnlyClose(
          nextState,
          source,
          fillQty,
          fillPrice,
          body.reason || `Đóng ${pctLabel}% (${hasCustomQty ? 'khối lượng tùy chỉnh' : 'theo tỷ lệ'} · Reduce-Only${execMeta ? ' · Demo' : ''})`
        );
        if (!result) {
          return sendJson(res, 400, { ok: false, error: 'CLOSE_FAILED', message: 'Không thể khớp khối lượng đóng.' });
        }
        recordCloseId(nextState, closeId);
        if (body.pendingOrderId && Array.isArray(nextState.pendingCloseOrders)) {
          nextState.pendingCloseOrders = nextState.pendingCloseOrders.filter((o) => o.id !== body.pendingOrderId);
        }

        const saved = await storage.saveWorkspace(nextState, { expectedRevision, now });
        if (!saved.ok) return sendJson(res, saved.status || 409, saved);
        await storage.appendLog(
          'CHART_TRADE',
          `${result.event} (${source})`,
          `${pctLabel}% @ ${fillPrice.toFixed(4)} · P/L ${result.realizedPnl.toFixed(2)} · Phí ${result.fee.toFixed(2)}${execMeta?.orderId ? ` · Demo ${execMeta.orderId}` : ''}`,
          result.realizedPnl >= 0 ? 'good' : 'bad',
          now
        );
        return sendJson(res, 200, {
          ok: true,
          reduceOnly: true,
          executionMode: positionExecutionMode(pos),
          ...(execMeta ? { execution: execMeta } : {}),
          workspace: saved.workspace,
          ...result,
          serverNow: now,
        });
      }

      // POST /api/sync?action=limit-close — Queue a Reduce-Only Limit Close order (never flips position)
      if (req.method === 'POST' && action === 'limit-close') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        if (body.reduceOnly === false) {
          return sendJson(res, 400, { ok: false, error: 'REDUCE_ONLY_REQUIRED', message: 'Lệnh Limit đóng bắt buộc ở chế độ Reduce-Only.' });
        }
        const source = ['Bot', 'Thủ công', 'Hedge'].includes(body.source) ? body.source : 'Thủ công';
        const limitPrice = Number(body.limitPrice);
        if (!Number.isFinite(limitPrice) || limitPrice <= 0) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_LIMIT_PRICE', message: 'Giá Limit đóng phải lớn hơn 0.' });
        }
        const closeId = normalizeCloseId(body.closeId);
        const ws = await storage.getWorkspace();
        if (closeId && Array.isArray(ws.state.processedCloseIds) && ws.state.processedCloseIds.includes(closeId)) {
          return sendJson(res, 200, { ok: true, idempotent: true, reduceOnly: true, workspace: ws, serverNow: now });
        }
        const pos = ws.state.positions?.[source];
        if (!pos) {
          return sendJson(res, 404, { ok: false, error: 'POSITION_NOT_FOUND', message: `Không có vị thế ${source} đang mở.` });
        }
        if (body.side !== undefined && Number(body.side) !== pos.side) {
          return sendJson(res, 400, { ok: false, error: 'SIDE_MISMATCH', message: 'Chiều vị thế không khớp lệnh đóng Limit.' });
        }
        const hasCustomQty = body.qty !== undefined && body.qty !== null && body.qty !== '';
        let orderQty = 0;
        let ratio = null;
        if (hasCustomQty) {
          const parsedQty = Number(body.qty);
          if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
            return sendJson(res, 400, { ok: false, error: 'INVALID_QTY', message: 'Khối lượng Limit phải lớn hơn 0.' });
          }
          orderQty = Math.min(parsedQty, pos.qty);
          ratio = Math.min(1, orderQty / pos.qty);
        } else {
          ratio = Number(body.ratio ?? 1);
          if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
            return sendJson(res, 400, { ok: false, error: 'INVALID_RATIO', message: 'Tỷ lệ đóng phải trong (0, 1].' });
          }
          orderQty = ratio >= 0.9999 ? pos.qty : pos.qty * ratio;
        }
        const nextState = structuredClone(ws.state);
        if (!Array.isArray(nextState.pendingCloseOrders)) nextState.pendingCloseOrders = [];
        const orderId = typeof body.id === 'string' && body.id.trim()
          ? body.id.trim().slice(0, 64)
          : `lclose_${now}_${Math.random().toString(36).slice(2, 8)}`;
        let exchangeOrderId = null;
        let execClientOid = null;
        let execMode = 'paper';
        if (positionExecutionMode(pos) === 'bitget-demo' && !isDemoExecution) {
          return sendJson(res, 409, { ok: false, error: 'DEMO_MODE_REQUIRED_FOR_CLOSE', message: 'Vị thế thuộc Bitget Demo. Không được đóng giả trong Paper; giữ nguyên vị thế để đối soát với sàn.' });
        }
        if (isDemoExecution && positionExecutionMode(pos) === 'bitget-demo') {
          execClientOid = (closeId || orderId).slice(0, 64);
          const execRes = await executionRouter.executeExit({
            symbol: ws.state.pair,
            side: pos.side,
            qty: orderQty,
            orderType: 'limit',
            price: limitPrice,
            clientOid: execClientOid,
            source,
            now,
          });
          if (!execRes.ok) {
            return sendJson(res, execRes.status || (execRes.unknownOrder ? 504 : 502), {
              ok: false,
              error: execRes.unknownOrder ? 'ORDER_UNKNOWN_RECOVERY_REQUIRED' : (execRes.error || 'LIMIT_CLOSE_FAILED'),
              message: execRes.message || 'Đặt lệnh Limit đóng trên Bitget Demo thất bại.',
              unknownOrder: Boolean(execRes.unknownOrder),
              requiresRecovery: true,
              reduceOnly: true,
              clientOid: execClientOid,
              serverNow: now,
            });
          }
          exchangeOrderId = execRes.orderId || null;
          execClientOid = execRes.clientOid || execClientOid;
          execMode = 'bitget-demo';
        }
        const order = {
          id: orderId,
          ...(closeId ? { closeId } : {}),
          ...(execClientOid ? { clientOid: execClientOid } : {}),
          ...(exchangeOrderId ? { exchangeOrderId } : {}),
          executionMode: execMode,
          source,
          side: pos.side,
          qty: orderQty,
          ratio,
          limitPrice,
          reduceOnly: true,
          createdAt: now,
          reason: String(body.reason || `Đóng Limit ${Math.round((ratio ?? 1) * 100)}% @ ${limitPrice.toFixed(4)}`).slice(0, 200),
        };
        nextState.pendingCloseOrders = [order, ...nextState.pendingCloseOrders.filter((o) => o.id !== orderId)].slice(0, 50);
        recordCloseId(nextState, closeId);
        const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
        const saved = await storage.saveWorkspace(nextState, { expectedRevision, now });
        if (!saved.ok) return sendJson(res, saved.status || 409, saved);
        await storage.appendLog('CHART_TRADE', `LIMIT CLOSE (${source})`, `Reduce-Only ${orderQty.toFixed(6)} @ ${limitPrice.toFixed(4)}${exchangeOrderId ? ` · Demo ${exchangeOrderId}` : ''}`, 'info', now);
        return sendJson(res, 200, { ok: true, reduceOnly: true, executionMode: execMode, order, workspace: saved.workspace, serverNow: now });
      }

      // POST /api/sync?action=cancel-limit-close — Cancel a pending Reduce-Only Limit Close order
      if (req.method === 'POST' && action === 'cancel-limit-close') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_ID', message: 'Thiếu mã lệnh Limit cần hủy.' });
        }
        const ws = await storage.getWorkspace();
        const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
        const nextState = structuredClone(ws.state);
        const target = (nextState.pendingCloseOrders || []).find((o) => o.id === id);
        if (!target) {
          return sendJson(res, 404, { ok: false, error: 'ORDER_NOT_FOUND', message: 'Không tìm thấy lệnh Limit chờ đóng.' });
        }
        if (pendingExecutionMode(target) === 'bitget-demo' && (!isDemoExecution || !(target.exchangeOrderId || target.clientOid))) {
          return sendJson(res, 409, { ok: false, error: 'DEMO_CANCEL_REQUIRES_EXCHANGE', message: 'Lệnh chờ Demo cần kết nối và mã lệnh sàn để hủy; giữ nguyên lệnh để đối soát.' });
        }
        if (isDemoExecution && pendingExecutionMode(target) === 'bitget-demo') {
          const cancelRes = await executionRouter.cancelOrder({
            symbol: ws.state.pair,
            orderId: target.exchangeOrderId || null,
            clientOid: target.clientOid || null,
            now,
          });
          if (!cancelRes.ok) {
            return sendJson(res, cancelRes.status || 502, {
              ok: false,
              error: cancelRes.error || 'CANCEL_FAILED',
              message: cancelRes.message || 'Không hủy được lệnh Limit trên Bitget Demo.',
              serverNow: now,
            });
          }
        }
        nextState.pendingCloseOrders = (nextState.pendingCloseOrders || []).filter((o) => o.id !== id);
        const saved = await storage.saveWorkspace(nextState, { expectedRevision, now });
        if (!saved.ok) return sendJson(res, saved.status || 409, saved);
        return sendJson(res, 200, { ok: true, cancelledId: id, workspace: saved.workspace, serverNow: now });
      }

      // POST /api/sync?action=batch-close — Atomic group close (LONG, SHORT, PROFIT, LOSS, ALL), Reduce-Only
      if (req.method === 'POST' && action === 'batch-close') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        if (body.reduceOnly === false) {
          return sendJson(res, 400, { ok: false, error: 'REDUCE_ONLY_REQUIRED', message: 'Đóng theo nhóm bắt buộc ở chế độ Reduce-Only.' });
        }
        const group = String(body.group || '').toUpperCase();
        if (!['LONG', 'SHORT', 'PROFIT', 'LOSS', 'ALL'].includes(group)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_GROUP', message: 'Nhóm đóng phải là LONG, SHORT, PROFIT, LOSS hoặc ALL.' });
        }
        const closeId = normalizeCloseId(body.closeId);
        const ws = await storage.getWorkspace();
        if (closeId && Array.isArray(ws.state.processedCloseIds) && ws.state.processedCloseIds.includes(closeId)) {
          return sendJson(res, 200, {
            ok: true,
            idempotent: true,
            reduceOnly: true,
            group,
            closedCount: 0,
            results: [],
            totalRealizedPnl: 0,
            totalFee: 0,
            totalReleasedMargin: 0,
            workspace: ws,
            serverNow: now,
          });
        }
        const fallbackPrice = Number(body.price);
        const pricesBySource = body.pricesBySource && typeof body.pricesBySource === 'object' ? body.pricesBySource : {};
        const nextState = structuredClone(ws.state);
        const openEntries = Object.entries(nextState.positions || {}).filter(([, p]) => Boolean(p));
        const matched = [];
        for (const [source, p] of openEntries) {
          const execPrice = Number(pricesBySource[source] ?? fallbackPrice);
          if (!Number.isFinite(execPrice) || execPrice <= 0) continue;
          const feeRate = Number(p.cfg?.fee ?? 0.0006);
          const netPnl = (execPrice - p.entry) * p.qty * p.side - execPrice * p.qty * feeRate;
          const matches =
            group === 'ALL' ||
            (group === 'LONG' && p.side === 1) ||
            (group === 'SHORT' && p.side === -1) ||
            (group === 'PROFIT' && netPnl > 0) ||
            (group === 'LOSS' && netPnl < 0);
          if (matches) matched.push({ source, execPrice, qty: p.qty });
        }
        if (!matched.length) {
          return sendJson(res, 200, {
            ok: true,
            reduceOnly: true,
            group,
            closedCount: 0,
            results: [],
            totalRealizedPnl: 0,
            totalFee: 0,
            totalReleasedMargin: 0,
            workspace: ws,
            serverNow: now,
          });
        }
        const results = [];
        const failed = [];
        let totalRealizedPnl = 0;
        let totalFee = 0;
        let totalReleasedMargin = 0;
        for (const item of matched) {
          const targetPos = nextState.positions?.[item.source];
          let fillPrice = item.execPrice;
          let fillQty = item.qty;
          if (positionExecutionMode(targetPos) === 'bitget-demo' && !isDemoExecution) {
            failed.push({ source: item.source, error: 'DEMO_MODE_REQUIRED_FOR_CLOSE', message: 'Vị thế Demo không được đóng giả trong Paper.' });
            continue;
          }
          if (isDemoExecution && targetPos && positionExecutionMode(targetPos) === 'bitget-demo') {
            const batchCid = `${closeId || `nbc_${ws.revision}`}_${item.source === 'Bot' ? 'B' : item.source === 'Hedge' ? 'H' : 'M'}`.slice(0, 64);
            const execRes = await executionRouter.executeExit({
              symbol: ws.state.pair,
              side: targetPos.side,
              qty: item.qty,
              orderType: 'market',
              clientOid: batchCid,
              source: item.source,
              now,
            });
            if (!execRes.ok) {
              failed.push({
                source: item.source,
                clientOid: batchCid,
                error: execRes.error || 'EXIT_FAILED',
                message: execRes.message || 'Đóng thất bại trên Bitget Demo.',
                unknownOrder: Boolean(execRes.unknownOrder),
              });
              continue;
            }
            if (Number.isFinite(Number(execRes.avgPrice)) && Number(execRes.avgPrice) > 0) {
              fillPrice = Number(execRes.avgPrice);
            }
            if (Number.isFinite(Number(execRes.filledQty)) && Number(execRes.filledQty) > 0) {
              fillQty = Math.min(Number(execRes.filledQty), targetPos.qty);
            }
          }
          const r = applyReduceOnlyClose(
            nextState,
            item.source,
            fillQty,
            fillPrice,
            body.reason || `Đóng theo nhóm ${group} (Reduce-Only)`
          );
          if (r) {
            results.push(r);
            totalRealizedPnl += r.realizedPnl;
            totalFee += r.fee;
            totalReleasedMargin += r.releasedMargin;
          }
        }
        if (failed.length === 0) {
          recordCloseId(nextState, closeId);
        }
        const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
        let savedWorkspace = ws;
        if (results.length > 0 || failed.length === 0) {
          const saved = await storage.saveWorkspace(nextState, { expectedRevision, now });
          if (!saved.ok) return sendJson(res, saved.status || 409, saved);
          savedWorkspace = saved.workspace;
        }
        await storage.appendLog(
          'CHART_TRADE',
          `BATCH CLOSE (${group})`,
          `Đóng ${results.length} vị thế${failed.length ? ` · lỗi=${failed.length}` : ''} · P/L ${totalRealizedPnl.toFixed(2)} · Phí ${totalFee.toFixed(2)}`,
          failed.length ? 'bad' : (totalRealizedPnl >= 0 ? 'good' : 'bad'),
          now
        );
        if (failed.length > 0) {
          const hasUnknown = failed.some((f) => f.unknownOrder);
          return sendJson(res, hasUnknown ? 504 : 502, {
            ok: false,
            partial: results.length > 0,
            requiresRecovery: true,
            unknownOrder: hasUnknown,
            reduceOnly: true,
            group,
            closedCount: results.length,
            results,
            failed,
            totalRealizedPnl,
            totalFee,
            totalReleasedMargin,
            workspace: savedWorkspace,
            serverNow: now,
          });
        }
        return sendJson(res, 200, {
          ok: true,
          reduceOnly: true,
          executionMode: executionRouter.mode,
          group,
          closedCount: results.length,
          results,
          totalRealizedPnl,
          totalFee,
          totalReleasedMargin,
          workspace: savedWorkspace,
          serverNow: now,
        });
      }

      // POST /api/sync?action=place-chart-order — Place validated paper LONG/SHORT from selected chart price
      if (req.method === 'POST' && action === 'place-chart-order') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const schema = await readSchema();
        if (!schema.ready) {
          const detail = [...(schema.missingTables || []), ...(schema.missingColumns || []), ...(schema.rlsIssues || [])].join(', ');
          return sendJson(res, 503, {
            ok: false,
            error: 'DB_SCHEMA_MISSING',
            message: `Schema Neon chưa đầy đủ (${detail || 'thiếu bảng'}). Hãy chạy ${schema.requiredMigration || 'neon/005_v621_consolidated_idempotent.sql'} trước khi mở lệnh.`,
            schemaReadiness: schema,
            serverNow: now,
          });
        }
        const side = Number(body.side);
        const entry = Number(body.price);
        const margin = Number(body.margin);
        const lev = Number(body.lev ?? 5);
        const sl = Number(body.stop);
        const tp = Number(body.target);
        if (![1, -1].includes(side)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_SIDE', message: 'Chiều lệnh phải là LONG hoặc SHORT.' });
        }
        if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(margin) || margin < 1 || !Number.isFinite(lev) || lev < 1 || lev > 30) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_ORDER', message: 'Giá hoặc ký quỹ không hợp lệ.' });
        }
        if (!Number.isFinite(sl) || !Number.isFinite(tp) || side * (entry - sl) <= 0 || side * (tp - entry) <= 0) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_SL_TP', message: 'Mức SL/TP không đúng chiều lệnh.' });
        }
        const ws = await storage.getWorkspace();
        if ((body.pair && body.pair !== ws.state.pair) || (body.marginMode && !['isolated', 'cross'].includes(body.marginMode))) {
          return sendJson(res, 409, { ok: false, error: 'CONFIG_MISMATCH', message: 'Cặp giao dịch hoặc ký quỹ không khớp Cloud.' });
        }

        const incomingClientOid = typeof body.clientOid === 'string' && body.clientOid.trim()
          ? body.clientOid.trim().slice(0, 64)
          : '';
        if (incomingClientOid && ws.state.positions['Thủ công']?.execution?.clientOid === incomingClientOid) {
          return sendJson(res, 200, {
            ok: true,
            idempotent: true,
            executionMode: executionRouter.mode,
            execution: ws.state.positions['Thủ công'].execution,
            workspace: ws,
            position: ws.state.positions['Thủ công'],
            paperOnly: PAPER_ONLY,
            liveTradingEnabled: LIVE_TRADING_ENABLED,
            serverNow: now,
          });
        }

        if (ws.state.positions['Thủ công']) {
          return sendJson(res, 409, { ok: false, error: 'POSITION_EXISTS', message: 'Đã có vị thế Thủ công đang mở.' });
        }
        if (hasForeignExecutionExposure(ws.state, executionRouter.mode)) {
          return sendJson(res, 409, { ok: false, error: 'MIXED_EXECUTION_EXPOSURE', message: 'Còn vị thế hoặc lệnh chờ thuộc chế độ khác. Cần đối soát trước khi mở lệnh mới.' });
        }
        const feeRate = Number(ws.state.strategy?.fee ?? 0.0006);
        const notional = margin * lev;
        const qty = notional / entry;
        const fee = notional * feeRate;
        const maxRiskUsdt = Number(ws.state.base || 100) * (Number(ws.state.strategy?.risk ?? 2) / 100);
        const estLoss = side * (entry - sl) * qty + fee * 2;
        if (estLoss > maxRiskUsdt * 1.05) {
          return sendJson(res, 400, {
            ok: false,
            error: 'CAPITAL_PROTECTION_EXCEEDED',
            message: `Rủi ro ước tính (${estLoss.toFixed(2)} USDT) vượt giới hạn phiên (${maxRiskUsdt.toFixed(2)} USDT).`,
          });
        }
        const usedMargin = Object.values(ws.state.positions)
          .filter(Boolean)
          .reduce((s, p) => s + Number(p.margin || 0), 0);
        if (ws.state.cash - usedMargin < margin + fee) {
          return sendJson(res, 400, { ok: false, error: 'INSUFFICIENT_FREE_MARGIN', message: 'Vốn khả dụng không đủ ký quỹ và phí.' });
        }
        const nextState = structuredClone(ws.state);
        const manualClientOid = (typeof body.clientOid === 'string' && body.clientOid.trim())
          ? body.clientOid.trim().slice(0, 64)
          : `nman_${now}_${ws.revision}_${side > 0 ? 'L' : 'S'}`.slice(0, 64);

        let fillEntry = entry;
        let fillQty = qty;
        let executionMeta = { mode: executionRouter.mode, clientOid: manualClientOid, status: 'FILLED' };

        if (isDemoExecution) {
          // Block manual Demo entry if unresolved unknown orders exist for manual flow? Allow explicit clientOid idempotency check in router.
          const execRes = await executionRouter.executeEntry({
            symbol: ws.state.pair,
            side,
            orderType: body.orderType === 'limit' ? 'limit' : 'market',
            qty,
            price: entry,
            stopLoss: sl,
            takeProfit: tp,
            marginMode: body.marginMode || nextState.marginMode || 'isolated',
            clientOid: manualClientOid,
            quoteTs: body.quoteTs != null ? Number(body.quoteTs) : null,
            source: 'Thủ công',
            now,
          });
          if (!execRes.ok) {
            return sendJson(res, execRes.status || (execRes.unknownOrder ? 504 : 502), {
              ok: false,
              error: execRes.unknownOrder ? 'ORDER_UNKNOWN_RECOVERY_REQUIRED' : (execRes.error || 'EXCHANGE_ORDER_FAILED'),
              message: execRes.message || 'Không gửi được lệnh lên Bitget Demo.',
              unknownOrder: Boolean(execRes.unknownOrder),
              requiresRecovery: Boolean(execRes.requiresRecovery),
              idempotent: Boolean(execRes.idempotent),
              clientOid: manualClientOid,
              serverNow: now,
            });
          }
          if (execRes.idempotent && ws.state.positions['Thủ công']?.execution?.clientOid === manualClientOid) {
            return sendJson(res, 200, {
              ok: true,
              idempotent: true,
              executionMode: executionRouter.mode,
              execution: executionMeta,
              workspace: ws,
              position: ws.state.positions['Thủ công'],
              paperOnly: PAPER_ONLY,
              liveTradingEnabled: LIVE_TRADING_ENABLED,
              serverNow: now,
            });
          }
          if (Number.isFinite(Number(execRes.avgPrice)) && Number(execRes.avgPrice) > 0) {
            fillEntry = Number(execRes.avgPrice);
          }
          if (Number.isFinite(Number(execRes.filledQty)) && Number(execRes.filledQty) > 0) {
            fillQty = Number(execRes.filledQty);
          }
          executionMeta = {
            mode: execRes.mode || 'bitget-demo',
            ...(execRes.orderId ? { orderId: execRes.orderId } : {}),
            clientOid: execRes.clientOid || manualClientOid,
            status: execRes.status || 'FILLED',
          };
        } else if (typeof body.clientOid === 'string' && body.clientOid.trim()) {
          // Paper mode optional durable idempotency check when clientOid is explicitly supplied.
          const paperRes = await executionRouter.executeEntry({
            symbol: ws.state.pair,
            side,
            orderType: body.orderType === 'limit' ? 'limit' : 'market',
            qty,
            price: entry,
            stopLoss: sl,
            takeProfit: tp,
            marginMode: body.marginMode || nextState.marginMode || 'isolated',
            clientOid: manualClientOid,
            source: 'Thủ công',
            now,
          });
          if (!paperRes.ok) {
            return sendJson(res, paperRes.status || 409, {
              ok: false,
              error: paperRes.error,
              message: paperRes.message,
              idempotent: Boolean(paperRes.idempotent),
              clientOid: manualClientOid,
              serverNow: now,
            });
          }
          if (paperRes.idempotent) {
            return sendJson(res, 200, {
              ok: true,
              idempotent: true,
              executionMode: 'paper',
              workspace: ws,
              position: ws.state.positions['Thủ công'],
              paperOnly: PAPER_ONLY,
              liveTradingEnabled: LIVE_TRADING_ENABLED,
              serverNow: now,
            });
          }
          executionMeta = { mode: 'paper', orderId: paperRes.orderId || undefined, clientOid: manualClientOid, status: 'FILLED' };
        }

        const pos = {
          id: ++nextState.cycle,
          source: 'Thủ công',
          opened: now,
          side,
          entry: fillEntry,
          anchor: fillEntry,
          qty: fillQty,
          total: fillQty,
          margin,
          adds: 1,
          stage: 0,
          real: -fee,
          best: fillEntry,
          stop: sl,
          stopType: 'HARD_STOP',
          initialRiskPct: Math.abs(fillEntry - sl) / fillEntry,
          execution: executionMeta,
          peakROE: 0,
          reversed: false,
          lastCheckedBar: nextState.botMeta?.lastBar || 0,
          cfg: {
            ...nextState.strategy,
            margin,
            lev,
            mode: body.marginMode || nextState.marginMode || 'isolated',
            manualProtection: { stop: sl, target: tp },
          },
        };
        nextState.positions['Thủ công'] = pos;
        nextState.cash -= fee;
        const ev = side === 1 ? 'BUY / LONG' : 'SELL / SHORT';
        nextState.logs.unshift({
          ts: now,
          session: nextState.session,
          cycle: pos.id,
          source: 'Thủ công',
          symbol: nextState.pair,
          leverage: lev,
          marginLimit: margin,
          marginMode: pos.cfg.mode,
          event: ev,
          side: side === 1 ? 'LONG' : 'SHORT',
          price: fillEntry,
          qty: fillQty,
          fee,
          pl: -fee,
          reason: String(body.reason || (isDemoExecution ? `Đặt lệnh Bitget Demo (${executionMeta.orderId || manualClientOid})` : 'Đặt lệnh giấy tương tác từ biểu đồ')),
        });
        const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
        const saved = await storage.saveWorkspace(nextState, { expectedRevision, now });
        if (!saved.ok) {
          if (isDemoExecution) {
            await storage.appendLog(
              'RECOVERY',
              'Lệch workspace sau khi đặt lệnh thủ công Demo',
              `${ws.state.pair} · ${manualClientOid} · ${saved.error}`,
              'bad',
              now
            ).catch(() => {});
          }
          return sendJson(res, saved.status || 409, {
            ...saved,
            ...(isDemoExecution ? { requiresReconcile: true, clientOid: manualClientOid } : {}),
          });
        }
        await storage.appendLog(
          'CHART_TRADE',
          `${ev} từ biểu đồ${isDemoExecution ? ' (Demo)' : ''}`,
          `${fillEntry.toFixed(4)} · ${margin} USDT × ${lev}x · SL ${sl.toFixed(4)} / TP ${tp.toFixed(4)}${executionMeta.orderId ? ` · ${executionMeta.orderId}` : ''}`,
          'good',
          now
        );
        return sendJson(res, 200, {
          ok: true,
          executionMode: executionRouter.mode,
          execution: executionMeta,
          workspace: saved.workspace,
          position: pos,
          paperOnly: PAPER_ONLY,
          liveTradingEnabled: LIVE_TRADING_ENABLED,
          serverNow: now,
        });
      }

      // POST /api/sync?action=reverse-position — Two-step safe reverse (Reduce-Only close first, confirm, then open opposite)
      if (req.method === 'POST' && action === 'reverse-position') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const schema = await readSchema();
        if (!schema.ready) {
          return sendJson(res, 503, {
            ok: false,
            error: 'DB_SCHEMA_MISSING',
            message: `Schema Neon chưa đầy đủ. Hãy chạy ${schema.requiredMigration || 'neon/005_v621_consolidated_idempotent.sql'}.`,
            schemaReadiness: schema,
            serverNow: now,
          });
        }
        const revRes = await executeSafeReversePosition({ storage, executionRouter, body, now });
        if (revRes.ok && typeof storage.appendLog === 'function') {
          await storage.appendLog(
            'CHART_TRADE',
            'Đảo vị thế an toàn 2 bước',
            `${revRes.position?.side === 1 ? 'LONG' : 'SHORT'} · ${revRes.executionMode}`,
            'info',
            now
          ).catch(() => {});
        }
        return sendJson(res, revRes.ok ? 200 : (revRes.status || 409), revRes);
      }

      res.setHeader('Allow', 'GET, PUT, POST');
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Phương thức không được hỗ trợ.' });
    } catch (err) {
      if (err?.code === '42P01') {
        return sendJson(res, 503, {
          ok: false,
          error: 'DB_SCHEMA_MISSING',
          message: 'Thiếu bảng dữ liệu trên Neon PostgreSQL (ví dụ nexo.execution_orders). Hãy chạy neon/005_v621_consolidated_idempotent.sql trước khi giao dịch.',
          requiredMigration: 'neon/005_v621_consolidated_idempotent.sql',
          serverNow: now,
        });
      }
      return sendJson(res, err?.status || 503, {
        ok: false,
        error: err?.code || 'DATABASE_UNAVAILABLE',
        message: err?.message || 'Lỗi kết nối database khi đồng bộ.',
        serverNow: now,
      });
    }
  };
}

export default async function modeAwareSync(req, res) {
  const mutation = req.method !== 'GET';
  try {
    if (mutation) {
      const auth = await authenticateRequest(req, getRuntime().storage, { allowExpired: true });
      if (!auth.ok) return sendJson(res,auth.status,auth);
    }
    const result = await modeHttpResponse({ mutation }, (runtime, captured) => createSyncHandler(runtime)(req,captured), res);
    if (result?.modeBusy) return sendJson(res,result.status,result);
  } catch (err) {
    if (!res.headersSent) return sendJson(res, err?.status || 503, { ok:false,error:err?.code || 'MODE_RUNTIME_UNAVAILABLE',message:'Không xác minh được trạng thái thực thi Cloud.' });
  }
}
