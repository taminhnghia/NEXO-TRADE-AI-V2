import {
  ALLOWED_FRAMES,
  ALLOWED_SYMBOLS,
  APP_VERSION,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  computeBotExecutionHealth,
  hasForeignExecutionExposure,
} from './constants.js';
import '../../public/nexo-v8-engine.js';
import { fetchPublicSnapshot } from './market.js';

const V8Engine = globalThis.NexoV8Engine;

const RADAR_CACHE_MS = 20_000;
const radarCache = new Map();

export function getV8Engine() {
  return V8Engine;
}

export async function buildV8IntelligenceSnapshot({
  workspaceState = {},
  bot = {},
  runtimeMode = 'SERVER_IN_PROCESS',
  bars = null,
  marketProvider = null,
  symbol = null,
  frame = null,
  now = Date.now(),
} = {}) {
  const safeSymbol = ALLOWED_SYMBOLS.includes(symbol) ? symbol : workspaceState.pair || 'ZECUSDT';
  const safeFrame = ALLOWED_FRAMES.includes(frame) ? frame : workspaceState.frame || '15m';
  const executionHealth = computeBotExecutionHealth(bot, now);

  let marketBars = Array.isArray(bars) ? bars : [];
  let dataQuality = marketBars.length >= 25 ? 'PROVIDED' : 'NOT_LOADED';
  let spreadBps = 2;

  if (!marketBars.length && typeof marketProvider === 'function') {
    try {
      const snap = await marketProvider(safeSymbol, safeFrame, 120);
      marketBars = Array.isArray(snap?.bars) ? snap.bars : [];
      if (snap?.quote && snap.quote.a > 0 && snap.quote.b > 0) {
        spreadBps = Number((((snap.quote.a - snap.quote.b) / snap.quote.b) * 10_000).toFixed(2));
      }
      dataQuality = marketBars.length >= 25 ? 'LIVE_PUBLIC_BITGET' : 'INSUFFICIENT_BARS';
    } catch {
      dataQuality = 'UNAVAILABLE';
      marketBars = [];
    }
  }

  const cycle = V8Engine.runAgentCycle({
    bars: marketBars,
    workspaceState,
    bot,
    executionHealth,
    symbol: safeSymbol,
    timeframe: safeFrame,
    spreadBps,
    now,
  });

  const closedLogs = (Array.isArray(workspaceState.logs) ? workspaceState.logs : []).filter(
    (l) => l && Number.isFinite(Number(l.pl)) && Number(l.pl) !== 0
  );
  const drift =
    closedLogs.length >= 16
      ? V8Engine.detectStrategyDrift(
          V8Engine.computeValidationMetrics(
            closedLogs.slice(Math.floor(closedLogs.length / 2)).map((l) => Number(l.pl)),
            Number(workspaceState.base || 100)
          ),
          V8Engine.computeValidationMetrics(
            closedLogs.slice(0, Math.floor(closedLogs.length / 2)).map((l) => Number(l.pl)),
            Number(workspaceState.base || 100)
          )
        )
      : { level: 'NONE', reasons: [], action: 'HOLD' };

  return {
    ok: true,
    version: APP_VERSION,
    engineVersion: V8Engine.ENGINE_VERSION,
    paperOnly: PAPER_ONLY,
    liveTradingEnabled: LIVE_TRADING_ENABLED,
    dataQuality,
    ...cycle,
    drift,
    strategySummary: {
      total: V8Engine.STRATEGY_REGISTRY.length,
      champions: V8Engine.STRATEGY_REGISTRY.filter((s) => s.status === 'CHAMPION').length,
      challengers: V8Engine.STRATEGY_REGISTRY.filter((s) => s.status === 'CHALLENGER').length,
      researchOnly: V8Engine.STRATEGY_REGISTRY.filter((s) => s.status === 'RESEARCH_ONLY').length,
      martingaleCount: V8Engine.STRATEGY_REGISTRY.filter((s) => s.martingale).length,
      items: V8Engine.STRATEGY_REGISTRY,
    },
    runtimeHonesty: {
      runtimeMode,
      alwaysOnDaemon: runtimeMode === 'SERVER_IN_PROCESS',
      serverlessNoteVi:
        'Trên Vercel Serverless, BOT chạy độc lập trình duyệt thông qua Cron bên ngoài gọi /api/bot?action=tick (CRON_SECRET), không phải vòng lặp 24/7 liên tục.',
      serverlessNoteEn:
        'On Vercel Serverless, browser-independent execution depends on external cron calls to /api/bot?action=tick (CRON_SECRET), not an always-on 24/7 daemon.',
    },
    serverNow: now,
  };
}

export async function scanV8MarketRadar({
  symbols = ALLOWED_SYMBOLS,
  frame = '15m',
  marketProvider = fetchPublicSnapshot,
  now = Date.now(),
} = {}) {
  const safeFrame = ALLOWED_FRAMES.includes(frame) ? frame : '15m';
  const safeSymbols = (Array.isArray(symbols) ? symbols : ALLOWED_SYMBOLS)
    .map((s) => String(s || '').toUpperCase())
    .filter((s) => ALLOWED_SYMBOLS.includes(s));

  const cacheKey = `${safeFrame}:${safeSymbols.join(',')}`;
  const cached = radarCache.get(cacheKey);
  if (cached && now - cached.at < RADAR_CACHE_MS && marketProvider === fetchPublicSnapshot) {
    return { ...cached.data, cached: true, serverNow: now };
  }

  const settled = await Promise.allSettled(
    safeSymbols.map(async (sym) => {
      const snap = await marketProvider(sym, safeFrame, 100);
      const quote = snap?.quote || {};
      const spreadBps =
        quote.a > 0 && quote.b > 0 ? Number((((quote.a - quote.b) / quote.b) * 10_000).toFixed(2)) : 0;
      const sig = V8Engine.buildSmartSignal(snap?.bars || [], {
        symbol: sym,
        timeframe: safeFrame,
        spreadBps,
        now,
      });
      return {
        ...sig,
        price: Number.isFinite(Number(quote.p)) ? Number(quote.p) : sig.price,
        spreadBps,
        fundingRate: Number.isFinite(Number(quote.funding)) ? Number(quote.funding) : null,
        dataQuality: Array.isArray(snap?.bars) && snap.bars.length >= 25 ? 'LIVE_PUBLIC_BITGET' : 'INSUFFICIENT_BARS',
      };
    })
  );

  const items = [];
  const unavailable = [];
  for (let i = 0; i < safeSymbols.length; i++) {
    const r = settled[i];
    if (r.status === 'fulfilled') {
      items.push(r.value);
    } else {
      unavailable.push({
        symbol: safeSymbols[i],
        timeframe: safeFrame,
        dataQuality: 'UNAVAILABLE',
        error: 'MARKET_DATA_UNAVAILABLE',
      });
    }
  }

  const ranked = V8Engine.rankOpportunities(items);
  const payload = {
    ok: true,
    version: APP_VERSION,
    frame: safeFrame,
    source: 'BITGET_PUBLIC_REST',
    isCalibratedProbability: false,
    scoreNote: 'Internal heuristic score (0–100), NOT win probability.',
    items: ranked,
    unavailable,
    cached: false,
    serverNow: now,
  };

  if (marketProvider === fetchPublicSnapshot) {
    radarCache.set(cacheKey, { at: now, data: payload });
  }
  return payload;
}

export function answerV8Copilot({
  query = '',
  lang = 'vi',
  workspaceState = {},
  bot = {},
  bars = [],
  now = Date.now(),
} = {}) {
  const executionHealth = computeBotExecutionHealth(bot, now);
  const cycle = V8Engine.runAgentCycle({
    bars: Array.isArray(bars) ? bars : [],
    workspaceState,
    bot,
    executionHealth,
    symbol: workspaceState.pair,
    timeframe: workspaceState.frame,
    now,
  });
  return {
    ...V8Engine.answerCopilotQuery(query, { ...cycle, bot }, lang === 'en' ? 'en' : 'vi'),
    version: APP_VERSION,
    serverNow: now,
  };
}

// Strict two-step safe reverse-position workflow:
// Step 1: Close current position reduce-only & confirm closed.
// Step 2: Re-check Capital Guardian & risk bounds, then open opposite position.
// Never assumes an atomic single-order exchange flip.
export async function executeSafeReversePosition({
  storage,
  executionRouter,
  body = {},
  now = Date.now(),
} = {}) {
  if (body.confirm !== true) {
    return {
      ok: false,
      status: 400,
      error: 'EXPLICIT_CONFIRMATION_REQUIRED',
      message: 'Đảo vị thế yêu cầu xác nhận 2 bước (confirm: true). Hệ thống không tự đảo lệnh.',
    };
  }
  const source = ['Thủ công', 'Bot'].includes(body.source) ? body.source : 'Thủ công';
  const execPrice = Number(body.price);
  if (!Number.isFinite(execPrice) || execPrice <= 0) {
    return { ok: false, status: 400, error: 'INVALID_PRICE', message: 'Thiếu giá thị trường hợp lệ để đảo vị thế.' };
  }
  const ws = await storage.getWorkspace();
  const bot = await storage.getBotLock();
  const expectedRevision = body.expectedRevision != null ? Number(body.expectedRevision) : ws.revision;
  if (ws.revision !== expectedRevision) {
    return { ok: false, status: 409, error: 'REVISION_CONFLICT', message: 'Dữ liệu Cloud đã thay đổi. Hãy đồng bộ lại.' };
  }
  const pos = ws.state.positions?.[source];
  if (!pos) {
    return { ok: false, status: 404, error: 'POSITION_NOT_FOUND', message: `Không có vị thế ${source} đang mở để đảo.` };
  }
  if (hasForeignExecutionExposure(ws.state, executionRouter.mode)) {
    return { ok: false, status: 409, error: 'MIXED_EXECUTION_EXPOSURE', message: 'Còn vị thế hoặc lệnh chờ thuộc chế độ khác. Cần đối soát trước.' };
  }

  const nextSide = pos.side === 1 ? -1 : 1;
  const lev = Math.min(30, Math.max(1, Number(body.leverage ?? pos.cfg?.lev ?? ws.state.strategy?.lev ?? 5)));
  const margin = Math.max(1, Number(body.margin ?? pos.margin ?? ws.state.strategy?.margin ?? 10));
  const slPct = Number(body.slPct ?? pos.cfg?.sl ?? ws.state.strategy?.sl ?? 0.004);
  const tpPct = Number(body.tpPct ?? pos.cfg?.tp ?? ws.state.strategy?.tp ?? 0.006);
  const nextSl = Number(body.stopLoss || execPrice * (1 - nextSide * slPct));
  const nextTp = Number(body.takeProfit || execPrice * (1 + nextSide * tpPct));
  if (nextSide * (execPrice - nextSl) <= 0 || nextSide * (nextTp - execPrice) <= 0) {
    return { ok: false, status: 400, error: 'INVALID_SL_TP', message: 'Mức SL/TP của vị thế đảo chiều không đúng phía giá thị trường.' };
  }

  const feeRate = Number(pos.cfg?.fee ?? ws.state.strategy?.fee ?? 0.0006);
  const nextNotional = margin * lev;
  const estLoss = nextSide * (execPrice - nextSl) * (nextNotional / execPrice) + nextNotional * feeRate * 2;
  const maxRiskUsdt = Number(ws.state.base || 100) * (Number(ws.state.strategy?.risk ?? 2) / 100);
  if (estLoss > maxRiskUsdt * 1.05) {
    return { ok: false, status: 400, error: 'CAPITAL_PROTECTION_EXCEEDED', message: `Rủi ro vị thế mới (${estLoss.toFixed(2)} USDT) vượt giới hạn phiên (${maxRiskUsdt.toFixed(2)} USDT).` };
  }

  // Capital Guardian check before touching anything (allow closing separately if blocked!).
  const guardian = V8Engine.evaluateCapitalGuardian(
    { leverage: lev, notional: nextNotional, spreadBps: Number(body.spreadBps || 2), reduceOnly: false },
    { ...ws.state, positions: { ...ws.state.positions, [source]: null } },
    bot,
    { now }
  );
  if (!guardian.approved) {
    return {
      ok: false,
      status: 409,
      error: 'CAPITAL_GUARDIAN_BLOCKED',
      message: `Đã chặn đảo vị thế: ${guardian.blocks.join(', ')}. Bạn vẫn có thể đóng vị thế hiện tại bằng Reduce-Only.`,
      guardian,
    };
  }

  const isDemo = executionRouter.mode === 'bitget-demo';
  const closeClientOid = `nrev_c_${now}_${ws.revision}`.slice(0, 64);
  const openClientOid = `nrev_o_${now}_${ws.revision}`.slice(0, 64);

  // STEP 1: Close current position reduce-only
  let closePrice = execPrice;
  if (isDemo) {
    const closeRes = await executionRouter.executeExit({
      symbol: ws.state.pair,
      side: pos.side,
      qty: pos.qty,
      orderType: 'market',
      price: execPrice,
      clientOid: closeClientOid,
      source,
      now,
    });
    if (!closeRes.ok) {
      return {
        ok: false,
        status: closeRes.unknownOrder ? 504 : 502,
        error: closeRes.unknownOrder ? 'REVERSE_CLOSE_UNKNOWN' : 'REVERSE_CLOSE_FAILED',
        message: 'Bước 1 (đóng Reduce-Only) chưa xác nhận thành công. Đã HỦY bước 2 (không mở lệnh ngược chiều).',
        step1Close: closeRes,
        step2Open: null,
      };
    }
    if (Number.isFinite(Number(closeRes.avgPrice)) && Number(closeRes.avgPrice) > 0) {
      closePrice = Number(closeRes.avgPrice);
    }
  }

  // Persist Step 1 closed state before attempting Step 2
  const afterClose = structuredClone(ws.state);
  const closeFee = closePrice * pos.qty * feeRate;
  const closePnl = (closePrice - pos.entry) * pos.qty * pos.side - closeFee;
  afterClose.cash += closePnl;
  afterClose.closed += 1;
  if (pos.real + closePnl > 0) afterClose.wins += 1;
  afterClose.positions[source] = null;
  afterClose.pendingCloseOrders = (afterClose.pendingCloseOrders || []).filter((o) => o.source !== source);
  afterClose.logs.unshift({
    ts: now,
    session: afterClose.session,
    cycle: pos.id,
    source,
    symbol: afterClose.pair,
    leverage: pos.cfg.lev,
    marginLimit: pos.cfg.margin,
    marginMode: pos.cfg.mode,
    event: 'REVERSE CLOSE',
    side: pos.side === 1 ? 'LONG' : 'SHORT',
    price: closePrice,
    qty: pos.qty,
    fee: closeFee,
    pl: closePnl,
    reason: 'Bước 1/2: Đóng Reduce-Only trước khi đảo chiều',
  });
  const savedClose = await storage.saveWorkspace(afterClose, { expectedRevision, now });
  if (!savedClose.ok) {
    return { ok: false, status: savedClose.status || 409, error: 'REVERSE_STATE_CONFLICT', message: 'Đã đóng bước 1 nhưng xung đột revision khi lưu. Hãy đối soát trước khi mở mới.' };
  }

  // STEP 2: Open opposite side only after Step 1 confirmed closed and saved
  let openPrice = execPrice;
  let openQty = nextNotional / openPrice;
  let openMeta = { mode: executionRouter.mode, clientOid: openClientOid, status: 'FILLED' };
  if (isDemo) {
    const openRes = await executionRouter.executeEntry({
      symbol: ws.state.pair,
      side: nextSide,
      orderType: 'market',
      qty: openQty,
      price: execPrice,
      stopLoss: nextSl,
      takeProfit: nextTp,
      marginMode: pos.cfg.mode || afterClose.marginMode || 'isolated',
      clientOid: openClientOid,
      source,
      now,
    });
    if (!openRes.ok) {
      return {
        ok: false,
        status: openRes.unknownOrder ? 504 : 502,
        error: openRes.unknownOrder ? 'REVERSE_OPEN_UNKNOWN' : 'REVERSE_OPEN_FAILED',
        message: 'Bước 1 đã đóng an toàn, nhưng Bước 2 (mở lệnh ngược chiều) thất bại. Vị thế hiện đang TRỐNG.',
        step1Closed: true,
        workspace: savedClose.workspace,
        step2Open: openRes,
      };
    }
    if (Number.isFinite(Number(openRes.avgPrice)) && Number(openRes.avgPrice) > 0) openPrice = Number(openRes.avgPrice);
    if (Number.isFinite(Number(openRes.filledQty)) && Number(openRes.filledQty) > 0) openQty = Number(openRes.filledQty);
    openMeta = { mode: 'bitget-demo', orderId: openRes.orderId || undefined, clientOid: openRes.clientOid || openClientOid, status: openRes.status || 'FILLED' };
  }

  const afterOpen = structuredClone(savedClose.workspace.state);
  const openFee = openPrice * openQty * feeRate;
  afterOpen.cash -= openFee;
  const newPos = {
    id: ++afterOpen.cycle,
    source,
    opened: now,
    side: nextSide,
    entry: openPrice,
    anchor: openPrice,
    qty: openQty,
    total: openQty,
    margin,
    adds: 1,
    stage: 0,
    real: -openFee,
    best: openPrice,
    stop: nextSl,
    stopType: 'HARD_STOP',
    initialRiskPct: Math.abs(openPrice - nextSl) / openPrice,
    execution: openMeta,
    peakROE: 0,
    reversed: true,
    lastCheckedBar: afterOpen.botMeta?.lastBar || 0,
    cfg: {
      ...afterOpen.strategy,
      margin,
      lev,
      mode: pos.cfg.mode || afterOpen.marginMode || 'isolated',
      manualProtection: { stop: nextSl, target: nextTp },
    },
  };
  afterOpen.positions[source] = newPos;
  afterOpen.logs.unshift({
    ts: now,
    session: afterOpen.session,
    cycle: newPos.id,
    source,
    symbol: afterOpen.pair,
    leverage: lev,
    marginLimit: margin,
    marginMode: newPos.cfg.mode,
    event: 'REVERSE OPEN',
    side: nextSide === 1 ? 'LONG' : 'SHORT',
    price: openPrice,
    qty: openQty,
    fee: openFee,
    pl: -openFee,
    reason: 'Bước 2/2: Mở vị thế ngược chiều sau khi xác nhận đã đóng',
  });
  if (afterOpen.logs.length > 5000) afterOpen.logs.length = 5000;

  const savedOpen = await storage.saveWorkspace(afterOpen, { expectedRevision: savedClose.workspace.revision, now });
  if (!savedOpen.ok) {
    return { ok: false, status: savedOpen.status || 409, error: 'REVERSE_OPEN_SAVE_CONFLICT', message: 'Bước 2 đã gửi nhưng xung đột lưu Neon. Cần đối soát.' };
  }

  return {
    ok: true,
    twoStepConfirmed: true,
    executionMode: executionRouter.mode,
    closedPnl: Number(closePnl.toFixed(4)),
    position: newPos,
    workspace: savedOpen.workspace,
    paperOnly: PAPER_ONLY,
    liveTradingEnabled: LIVE_TRADING_ENABLED,
    serverNow: now,
  };
}
