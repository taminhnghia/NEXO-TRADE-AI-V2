import { authenticateRequest } from './_lib/auth.js';
import {
  APP_VERSION,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  computeBotExecutionHealth,
} from './_lib/constants.js';
import { getAction, readJsonBody, sendJson } from './_lib/http.js';
import { getRuntime } from './_lib/runtime.js';

export function createSyncHandler(deps = {}) {
  return async function handler(req, res) {
    const { storage } = deps.storage ? deps : getRuntime();
    const action = req._nexoAction || getAction(req, 'state');
    const body = await readJsonBody(req);
    const now = deps.now ? deps.now() : Date.now();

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

      // GET /api/sync — Read synced Desktop/Mobile workspace (allowed even after 48h for risk monitoring)
      if (req.method === 'GET') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);

        const [workspace, bot, logs, sessions] = await Promise.all([
          storage.getWorkspace(),
          storage.getBotLock(),
          storage.listLogs(40),
          storage.listSessions(true),
        ]);
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          paperOnly: PAPER_ONLY,
          liveTradingEnabled: LIVE_TRADING_ENABLED,
          storage: storageInfo,
          auth: authCheck.meta,
          workspace,
          bot,
          executionHealth: computeBotExecutionHealth(bot, now),
          logs,
          sessions,
          serverNow: now,
        });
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

        const saved = await storage.saveWorkspace(body.state, { expectedRevision, now });
        if (!saved.ok) {
          return sendJson(res, saved.status || 409, saved);
        }
        return sendJson(res, 200, {
          ok: true,
          workspace: saved.workspace,
          serverNow: now,
        });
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

      // POST /api/sync?action=partial-close — Close full or partial position directly from chart
      if (req.method === 'POST' && action === 'partial-close') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: true, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const source = ['Bot', 'Thủ công', 'Hedge'].includes(body.source) ? body.source : 'Thủ công';
        const ratio = Number(body.ratio ?? 1);
        const execPrice = Number(body.price);
        if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_RATIO', message: 'Tỷ lệ đóng phải trong (0, 1].' });
        }
        if (!Number.isFinite(execPrice) || execPrice <= 0) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_PRICE', message: 'Thiếu giá khớp hợp lệ.' });
        }
        const ws = await storage.getWorkspace();
        const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
        const pos = ws.state.positions?.[source];
        if (!pos) {
          return sendJson(res, 404, { ok: false, error: 'POSITION_NOT_FOUND', message: `Không có vị thế ${source} đang mở.` });
        }
        const nextState = structuredClone(ws.state);
        const p = nextState.positions[source];
        const qty = ratio >= 0.9999 ? p.qty : p.qty * ratio;
        const fee = execPrice * qty * Number(p.cfg?.fee ?? 0.0006);
        const pl = (execPrice - p.entry) * qty * p.side - fee;
        nextState.cash += pl;
        p.real += pl;
        p.margin *= 1 - qty / p.qty;
        p.qty -= qty;
        const ev = ratio >= 0.9999 ? 'MANUAL CLOSE' : 'PARTIAL CLOSE';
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
          reason: String(body.reason || `Đóng ${Math.round(ratio * 100)}% trực tiếp từ biểu đồ`),
        });
        if (nextState.logs.length > 5000) nextState.logs.length = 5000;
        if (p.qty < 1e-9) {
          nextState.closed += 1;
          if (p.real > 0) nextState.wins += 1;
          nextState.positions[source] = null;
        }
        const saved = await storage.saveWorkspace(nextState, { expectedRevision, now });
        if (!saved.ok) return sendJson(res, saved.status || 409, saved);
        await storage.appendLog('CHART_TRADE', `${ev} (${source})`, `${Math.round(ratio * 100)}% @ ${execPrice.toFixed(4)} · P/L ${pl.toFixed(2)}`, pl >= 0 ? 'good' : 'bad', now);
        return sendJson(res, 200, { ok: true, workspace: saved.workspace, realizedPnl: pl, event: ev, serverNow: now });
      }

      // POST /api/sync?action=place-chart-order — Place validated paper LONG/SHORT from selected chart price
      if (req.method === 'POST' && action === 'place-chart-order') {
        const authCheck = await authenticateRequest(req, storage, { allowExpired: false, now });
        if (!authCheck.ok) return sendJson(res, authCheck.status, authCheck);
        const side = Number(body.side);
        const entry = Number(body.price);
        const margin = Number(body.margin);
        const lev = Math.min(30, Math.max(1, Number(body.lev || 5)));
        const sl = Number(body.stop);
        const tp = Number(body.target);
        if (![1, -1].includes(side)) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_SIDE', message: 'Chiều lệnh phải là LONG hoặc SHORT.' });
        }
        if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(margin) || margin < 1) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_ORDER', message: 'Giá hoặc ký quỹ không hợp lệ.' });
        }
        if (!Number.isFinite(sl) || !Number.isFinite(tp) || side * (entry - sl) <= 0 || side * (tp - entry) <= 0) {
          return sendJson(res, 400, { ok: false, error: 'INVALID_SL_TP', message: 'Mức SL/TP không đúng chiều lệnh.' });
        }
        const ws = await storage.getWorkspace();
        if (ws.state.positions['Thủ công']) {
          return sendJson(res, 409, { ok: false, error: 'POSITION_EXISTS', message: 'Đã có vị thế Thủ công đang mở.' });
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
        const pos = {
          id: ++nextState.cycle,
          source: 'Thủ công',
          opened: now,
          side,
          entry,
          anchor: entry,
          qty,
          total: qty,
          margin,
          adds: 1,
          stage: 0,
          real: -fee,
          best: entry,
          stop: sl,
          stopType: 'HARD_STOP',
          initialRiskPct: Math.abs(entry - sl) / entry,
          peakROE: 0,
          reversed: false,
          lastCheckedBar: nextState.botMeta?.lastBar || 0,
          cfg: {
            ...nextState.strategy,
            margin,
            lev,
            mode: nextState.marginMode || 'isolated',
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
          price: entry,
          qty,
          fee,
          pl: -fee,
          reason: String(body.reason || 'Đặt lệnh giấy tương tác từ biểu đồ'),
        });
        const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
        const saved = await storage.saveWorkspace(nextState, { expectedRevision, now });
        if (!saved.ok) return sendJson(res, saved.status || 409, saved);
        await storage.appendLog('CHART_TRADE', `${ev} từ biểu đồ`, `${entry.toFixed(4)} · ${margin} USDT × ${lev}x · SL ${sl.toFixed(4)} / TP ${tp.toFixed(4)}`, 'good', now);
        return sendJson(res, 200, { ok: true, workspace: saved.workspace, position: pos, paperOnly: true, liveTradingEnabled: false, serverNow: now });
      }

      res.setHeader('Allow', 'GET, PUT, POST');
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'Phương thức không được hỗ trợ.' });
    } catch (err) {
      return sendJson(res, err?.status || 503, {
        ok: false,
        error: err?.code || 'DATABASE_UNAVAILABLE',
        message: err?.message || 'Lỗi kết nối database khi đồng bộ.',
        serverNow: now,
      });
    }
  };
}

export default createSyncHandler();
