import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  AUTH_MAX_AGE_MS,
  positionExecutionMode,
  hasForeignExecutionExposure,
  FRAME_MS,
  LIVE_TRADING_ENABLED,
  PAPER_ONLY,
  computeBotExecutionHealth,
  isValidClosedBars,
  isValidFreshQuote,
} from './constants.js';
import { fetchPublicSnapshot } from './market.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

let cachedEngineLibs = null;

// Reuse the EXACT V5.8.4 calculation modules inside Node so browser & server math are identical.
export function loadV584Modules() {
  if (cachedEngineLibs) return cachedEngineLibs;
  const ctx = vm.createContext({ Math, Number, Date, Array, Map, Set, Object, isFinite });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  for (const file of ['indicators.js', 'fibonacci.js', 'margin-mode.js', 'portfolio.js', 'manual-protection.js', 'protection.js', 'adaptive-risk.js']) {
    const code = fs.readFileSync(path.join(publicDir, file), 'utf-8');
    vm.runInContext(code, ctx, { filename: file });
  }
  cachedEngineLibs = {
    indicators: ctx.NexoIndicators,
    fibonacci: ctx.NexoFibonacci,
    marginMode: ctx.NexoMarginMode,
    portfolio: ctx.NexoPortfolio,
    manual: ctx.NexoManual,
    protection: ctx.NexoProtection,
    adaptive: ctx.NexoAdaptiveRisk,
  };
  return cachedEngineLibs;
}

export function createBotEngine(storage, options = {}) {
  const snapshotProvider = options.snapshotProvider || fetchPublicSnapshot;
  const executionRouter = options.executionRouter || null;
  const isExchangeBacked = () => Boolean(executionRouter && executionRouter.mode === 'bitget-demo');

  async function verifyOwnerSessionActive(ownerSessionId, atNow) {
    if (!ownerSessionId) return { active: false, reason: 'NO_OWNER_SESSION' };
    const session = await storage.getSessionById(ownerSessionId);
    if (!session || session.revokedAt) return { active: false, reason: 'SESSION_REVOKED' };
    if (atNow >= session.lastVerifiedLoginAt + AUTH_MAX_AGE_MS) {
      return { active: false, reason: 'REAUTH_REQUIRED_48H' };
    }
    return { active: true, session };
  }

  async function runTick({ now = Date.now(), reason = 'SCHEDULED_TICK', execId: requestedExecId = null } = {}) {
    // Hard safety guard — never execute real orders.
    if (!PAPER_ONLY || LIVE_TRADING_ENABLED) {
      throw new Error('LIVE_TRADING_DISABLED');
    }

    // P0.2: Acquire DB-backed distributed execution lock (works across instances, cron & manual ticks).
    let lease;
    try {
      lease = await storage.acquireExecutionLock({ now, requestedExecId });
    } catch (err) {
      return {
        ok: false,
        status: err?.status || 503,
        error: err?.code || 'DATABASE_UNAVAILABLE',
        message: err?.message || 'Không thể lấy khóa thực thi từ database.',
      };
    }

    if (!lease.ok) {
      return {
        ok: false,
        skipped: true,
        status: lease.status || 409,
        error: lease.error,
        message: lease.message,
        bot: lease.bot,
      };
    }

    const { execId, fencingToken, bot } = lease;
    let committed = false;

    try {
      const workspace = await storage.getWorkspace();
      const state = structuredClone(workspace.state);
      const hasOpenPositions = !!(state.positions.Bot || state.positions['Thủ công']);

      // When BOT is stopped/paused and no open positions require SL/TP management, record heartbeat cleanly & skip network.
      if (bot.state !== 'RUNNING' && !hasOpenPositions) {
        const res = await storage.commitBotTickAtomic({
          execId,
          fencingToken,
          expectedWorkspaceRevision: workspace.revision,
          stateMutated: false,
          lastError: bot.lastError,
          nextBotState: null,
          renewLease: false,
          recordTick: false,
          now,
        });
        committed = true;
        if (!res.ok) return res;
        return {
          ok: true,
          skipped: true,
          reason: `BOT_${bot.state}`,
          execId,
          fencingToken,
          bot: res.bot,
          executionHealth: computeBotExecutionHealth(res.bot, now),
        };
      }

      // P0.4: Check 48h session expiry on EVERY server tick (even when there is no trading signal!).
      const ownerCheck = await verifyOwnerSessionActive(bot.ownerSessionId, now);
      let ownerExpired48h = !ownerCheck.active;
      let nextBotState = null;
      let tickNote = null;
      let stateMutated = false;

      if (bot.state === 'RUNNING' && ownerExpired48h) {
        nextBotState = 'PAUSED';
        tickNote =
          ownerCheck.reason === 'REAUTH_REQUIRED_48H'
            ? 'Phiên xác thực đã hết hạn 48 giờ — ngừng mở lệnh mới (vẫn bảo vệ SL/TP vị thế đang mở).'
            : 'Phiên chủ sở hữu không còn hiệu lực — đã tạm dừng mở lệnh mới (vẫn bảo vệ SL/TP).';
        if (state.botMeta.pending !== 0) {
          state.botMeta.pending = 0;
          stateMutated = true;
        }
      }

      const libs = loadV584Modules();
      const P = libs.portfolio;
      const frame = state.frame || state.strategy?.frame || '15m';
      const ms = FRAME_MS[frame] || FRAME_MS['15m'];

      let snap;
      try {
        snap = await snapshotProvider(state.pair, frame, 220);
      } catch (err) {
        const msg = `Lỗi dữ liệu Bitget: ${err instanceof Error ? err.message : 'không rõ'}`;
        const commitErr = await storage.commitBotTickAtomic({
          execId,
          fencingToken,
          expectedWorkspaceRevision: workspace.revision,
          stateMutated,
          nextState: stateMutated ? state : null,
          lastError: msg,
          nextBotState,
          renewLease: (nextBotState || bot.state) === 'RUNNING',
          recordTick: true,
          logEntry: tickNote
            ? { id: `ticklog-${execId}`, kind: 'AUTH', title: 'Tạm dừng mở lệnh do xác thực 48h', detail: `${tickNote} · ${msg}`, level: 'bad' }
            : null,
          now,
        });
        committed = true;
        if (!commitErr.ok) return commitErr;
        return {
          ok: false,
          status: 503,
          error: 'MARKET_DATA_UNAVAILABLE',
          message: msg,
          execId,
          fencingToken,
          bot: commitErr.bot,
          executionHealth: computeBotExecutionHealth(commitErr.bot, now),
        };
      }

      const { quote, bars } = snap || {};

      // P0.5: Validate quote (price, bid, ask, mark, freshness) before ANY processing.
      if (!isValidFreshQuote(quote, state.pair, now)) {
        const msg = 'Giá thị trường/bid/ask không hợp lệ hoặc quá hạn; tạm ngừng khớp lệnh ảo.';
        const commitStale = await storage.commitBotTickAtomic({
          execId,
          fencingToken,
          expectedWorkspaceRevision: workspace.revision,
          stateMutated,
          nextState: stateMutated ? state : null,
          lastError: tickNote ? `${tickNote} · ${msg}` : msg,
          nextBotState,
          renewLease: (nextBotState || bot.state) === 'RUNNING',
          recordTick: true,
          logEntry: tickNote
            ? { id: `ticklog-${execId}`, kind: 'AUTH', title: 'Tạm dừng mở lệnh do xác thực 48h', detail: tickNote, level: 'bad' }
            : null,
          now,
        });
        committed = true;
        if (!commitStale.ok) return commitStale;
        return {
          ok: false,
          status: 503,
          error: 'QUOTE_STALE',
          message: msg,
          execId,
          fencingToken,
          bot: commitStale.bot,
          executionHealth: computeBotExecutionHealth(commitStale.bot, now),
        };
      }

      const active = () => [state.positions.Bot, state.positions['Thủ công']].filter(Boolean);
      const botCash = () =>
        state.base +
        state.logs
          .filter((x) => x.session === state.session && x.source === 'Bot' && Number.isFinite(x.pl))
          .reduce((sum, x) => sum + x.pl, 0);

      const actionsTaken = [];
      let openedNewOrder = false;

      const pushLog = (p, event, price, pl, qty, fee) => {
        state.logs.unshift({
          ts: quote.ts,
          session: state.session,
          cycle: p.id,
          source: p.source,
          symbol: state.pair,
          leverage: p.cfg.lev,
          marginLimit: p.cfg.margin,
          marginMode: libs.marginMode.normalize(p.cfg.mode),
          event,
          side: p.side === 1 ? 'LONG' : 'SHORT',
          price,
          qty,
          fee,
          pl,
        });
        if (state.logs.length > 5000) state.logs.length = 5000;
        actionsTaken.push(`${p.source}: ${event}`);
        stateMutated = true;
      };

      const closePartial = async (p, q, event) => {
        if (!p || state.positions[p.source] !== p) return false;
        let price = p.side === 1 ? quote.b : quote.a;
        let qty = Math.min(q, p.qty);
        if (!(qty > 0)) return false;

        let execTag = '';
        if (positionExecutionMode(p) === 'bitget-demo' && !isExchangeBacked()) {
          tickNote = 'Vị thế Bitget Demo chưa thể đóng trong Paper; giữ nguyên để đối soát.';
          return false;
        }
        if (isExchangeBacked() && positionExecutionMode(p) === 'bitget-demo') {
          const eventSlug = String(event || 'exit').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12) || 'exit';
          const exitCid = `nbx_${p.id}_${p.stage}_${eventSlug}_${Math.round(qty * 1e5)}`.slice(0, 64);
          const execRes = await executionRouter.executeExit({
            symbol: state.pair,
            side: p.side,
            qty,
            orderType: 'market',
            clientOid: exitCid,
            source: p.source,
            now,
          });
          if (!execRes.ok) {
            const failNote = execRes.unknownOrder
              ? `Đóng ${p.source} (${event}) chưa rõ trạng thái trên Bitget Demo — giữ nguyên vị thế, cần reconcile.`
              : `Đóng ${p.source} (${event}) bị Bitget Demo từ chối: ${execRes.message || execRes.error}`;
            tickNote = tickNote ? `${tickNote} · ${failNote}` : failNote;
            if (typeof storage.appendLog === 'function') {
              await storage.appendLog(
                execRes.unknownOrder ? 'RECOVERY' : 'EXECUTION',
                execRes.unknownOrder ? 'Đóng lệnh Demo chưa rõ — cần đối soát' : 'Đóng lệnh Demo thất bại',
                `${p.source} · ${exitCid} · ${execRes.error || 'EXIT_FAILED'}`,
                'bad',
                now
              ).catch(() => {});
            }
            return false;
          }
          if (Number.isFinite(Number(execRes.avgPrice)) && Number(execRes.avgPrice) > 0) {
            price = Number(execRes.avgPrice);
          }
          if (Number.isFinite(Number(execRes.filledQty)) && Number(execRes.filledQty) > 0) {
            qty = Math.min(Number(execRes.filledQty), p.qty);
          }
          execTag = execRes.orderId ? ` [Demo ${execRes.orderId}]` : ` [Demo ${execRes.clientOid}]`;
        }

        const fee = price * qty * p.cfg.fee;
        const pl = (price - p.entry) * qty * p.side - fee;
        state.cash += pl;
        p.real += pl;
        p.margin *= 1 - qty / p.qty;
        p.qty -= qty;
        pushLog(p, `${event}${execTag}`, price, pl, qty, fee);
        if (p.qty < 1e-9) {
          state.closed += 1;
          if (p.real > 0) state.wins += 1;
          state.positions[p.source] = null;
          if (p.source === 'Bot') {
            state.botMeta.coolUntil = state.botMeta.lastBar + ms;
            state.botMeta.pending = 0;
            const bs = libs.protection.stats(state.logs, state.session, 'Bot');
            if (bs.streak >= 2) {
              state.locked = true;
              state.botMeta.signalReason = 'Bảo vệ vốn: BOT thua liên tiếp 2 vị thế; đã khóa.';
            }
          }
          // P0.5: targetHit is strictly SEPARATE from locked (capital protection lock).
          // Reaching targetHit marks profit target achieved WITHOUT stopping further valid entries.
          if (p.source === 'Bot' && botCash() >= state.base * (1 + p.cfg.target / 100) && !state.targetHit) {
            state.targetHit = true;
            stateMutated = true;
          }
          if (p.source === 'Bot' && botCash() <= state.base * (1 - p.cfg.risk / 100)) {
            state.locked = true;
          }
        }
        return true;
      };

      // 1. Evaluate Cross pool & Isolated liquidation checks (always runs for risk management).
      const crossPool = P.crossPool(state.cash, active(), quote.mark);
      if (crossPool.breached) {
        for (const p of active().filter((x) => x.cfg.mode === 'cross')) {
          await closePartial(p, p.qty, 'Thanh lý Cross ước tính (server)');
        }
        state.locked = true;
      }
      for (const p of active().filter((x) => x.cfg.mode !== 'cross')) {
        const liq = libs.marginMode.liquidation({
          entry: p.entry,
          qty: p.qty,
          side: p.side,
          mode: p.cfg.mode,
          cash: state.cash,
          margin: p.margin,
        });
        if (liq > 0 && p.side * (quote.mark - liq) <= 0) {
          await closePartial(p, p.qty, 'Thanh lý Isolated ước tính (server)');
          state.locked = true;
        }
      }

      // 2. Validate closed contiguous candles before computing signals.
      const validHistory = isValidClosedBars(bars, ms, now, 80);

      if (validHistory) {
        const d = libs.indicators.compute(bars);
        const sig = libs.protection.signal(bars, d);
        state.botMeta.lastBar = bars.at(-1).t;
        state.botMeta.signalSide = sig.side;
        state.botMeta.signalReason = sig.reason;
        if (bot.state === 'RUNNING' && !ownerExpired48h && state.botMeta.lastSignal !== state.botMeta.lastBar) {
          state.botMeta.lastSignal = state.botMeta.lastBar;
          state.botMeta.pending = sig.side;
          stateMutated = true;
        }
      }

      state.botMeta.lastPrice = quote.p;
      state.botMeta.lastQuoteAt = quote.ts;

      // 3. Manage existing open positions (SL/TP/ROE recovery/maxHold/early exit/trailing).
      for (const p of active()) {
        const ep = p.side === 1 ? quote.b : quote.a;
        if (p.cfg.manualProtection) {
          const alarm = libs.manual.trigger(p.side, ep, p.stop, p.cfg.manualProtection.target);
          if (alarm) await closePartial(p, p.qty, `${alarm} (server)`);
          continue;
        }
        const roe = (((ep - p.entry) * p.qty * p.side) / p.margin) * 100;
        if (roe > p.peakROE) {
          p.peakROE = roe;
          stateMutated = true;
        }
        if (p.peakROE >= p.cfg.peak && roe < 0 && !p.reversed) {
          p.reversed = true;
          stateMutated = true;
        }
        if (p.side * (ep - p.stop) <= 0) {
          await closePartial(p, p.qty, 'Cắt lỗ / dừng động (server)');
        } else if (p.reversed && roe >= p.cfg.recover) {
          await closePartial(p, p.qty, 'Chốt hồi phục ROE (server)');
        } else if (p.cfg.maxHold > 0 && quote.ts - p.opened >= p.cfg.maxHold * 60_000) {
          await closePartial(p, p.qty, 'Hết thời hạn giữ (server)');
        } else if (validHistory && state.botMeta.lastBar > p.lastCheckedBar) {
          p.lastCheckedBar = state.botMeta.lastBar;
          stateMutated = true;
          if (roe >= p.cfg.early && state.botMeta.signalSide !== p.side) {
            await closePartial(p, p.qty, 'Chốt sớm · động lượng suy yếu (server)');
          }
        }
        while (
          state.positions[p.source] === p &&
          p.stage < 3 &&
          p.side * (ep / p.entry - 1) >= p.cfg.tp * [1, 1.5, 2][p.stage]
        ) {
          const k = p.stage;
          const closedTp = await closePartial(p, p.total * [0.3, 0.3, 0.25][k], `TP${k + 1} (server)`);
          if (!closedTp) break;
          p.stage += 1;
          if (state.positions[p.source] === p) {
            p.stop = p.entry * (1 + p.side * (p.stage >= 2 ? p.cfg.tp : 0));
            p.best = ep;
            stateMutated = true;
          }
        }
        if (state.positions[p.source] === p && p.stage >= 3) {
          const best = p.side === 1 ? Math.max(p.best, ep) : Math.min(p.best, ep);
          const trail = best * (1 - p.side * p.cfg.sl);
          const nextStop = p.side === 1 ? Math.max(p.stop, trail) : Math.min(p.stop, trail);
          if (best !== p.best || nextStop !== p.stop) {
            p.best = best;
            p.stop = nextStop;
            stateMutated = true;
          }
        }
      }

      // 4. Enforce BOT session loss limit (distinct from targetHit!).
      if (state.positions.Bot) {
        const bp = state.positions.Bot;
        if (botCash() + P.pnl(bp, quote.mark) <= state.base * (1 - bp.cfg.risk / 100)) {
          await closePartial(bp, bp.qty, 'Hạn mức lỗ phiên BOT (server)');
          state.locked = true;
        }
      }

      // 5. Open new BOT position ONLY when: RUNNING, unlocked (targetHit alone does NOT block!),
      //    valid closed history, no open Bot position, cooldown elapsed, streak < 2, and owner auth < 48h.
      if (state.locked && bot.state === 'RUNNING') {
        nextBotState = 'PAUSED';
        tickNote = 'BOT đã tự tạm dừng do chạm giới hạn bảo vệ vốn.';
      } else if (
        bot.state === 'RUNNING' &&
        !ownerExpired48h &&
        validHistory &&
        !state.positions.Bot &&
        !hasForeignExecutionExposure(state, executionRouter?.mode || 'paper') &&
        !state.locked &&
        state.botMeta.pending &&
        state.botMeta.lastBar >= state.botMeta.coolUntil
      ) {
        const bs = libs.protection.stats(state.logs, state.session, 'Bot');
        if (bs.streak >= 2) {
          state.locked = true;
          nextBotState = 'PAUSED';
          tickNote = 'Bảo vệ vốn: hai vị thế BOT thua liên tiếp.';
          state.botMeta.pending = 0;
          stateMutated = true;
        } else {
          // P0.4: Re-verify auth & lock fencing right before constructing/committing a NEW order!
          const preCommitAuth = await verifyOwnerSessionActive(bot.ownerSessionId, now);
          const preCommitLock = await storage.getBotLock();
          if (!preCommitAuth.active) {
            ownerExpired48h = true;
            nextBotState = 'PAUSED';
            tickNote = 'Phiên xác thực đã hết hạn/thu hồi trước khi khớp lệnh — đã hủy mở mới.';
            state.botMeta.pending = 0;
            stateMutated = true;
          } else if (
            preCommitLock.state !== 'RUNNING' ||
            preCommitLock.execId !== execId ||
            Number(preCommitLock.fencingToken) !== Number(fencingToken)
          ) {
            return {
              ok: false,
              status: 409,
              error: 'STALE_FENCING_TOKEN',
              message: 'BOT đã nhận lệnh STOP/PAUSE/TAKEOVER trước khi mở vị thế mới.',
              execId,
              fencingToken,
              bot: preCommitLock,
            };
          } else {
            const strat = state.strategy;
            // P0.5: Never auto-increase leverage; enforce configured bounds strictly.
            const lev = Math.min(30, Math.max(1, Number(strat.lev) || 5));
            const effectiveCash = botCash() - P.riskReserve(active().filter((x) => x.source === 'Bot'));
            const sized = libs.protection.size({
              base: state.base,
              cash: effectiveCash,
              margin: strat.margin,
              lev,
              sl: strat.sl,
              fee: strat.fee,
              risk: strat.risk,
              bid: quote.b,
              ask: quote.a,
            });
            const margin = Math.min(sized.margin, P.free(state.cash, active(), quote.mark) / (1 + lev * strat.fee));
            if (margin >= 1) {
              const side = state.botMeta.pending;
              const entry = side === 1 ? quote.a : quote.b;
              const notional = margin * lev;
              const qty = notional / entry;
              const fee = notional * strat.fee;
              const pos = {
                id: ++state.cycle,
                source: 'Bot',
                opened: quote.ts,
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
                stop: entry * (1 - side * strat.sl),
                peakROE: 0,
                reversed: false,
                lastCheckedBar: state.botMeta.lastBar,
                cfg: {
                  ...strat,
                  lev,
                  margin,
                  mode: libs.marginMode.normalize(state.marginMode),
                  protected: true,
                },
              };
              if (P.riskReserve([pos]) + fee <= botCash() - state.base * (1 - strat.risk / 100) + 1e-8) {
                let exchangeEntryAccepted = null;
                if (isExchangeBacked()) {
                  // Block new BOT entries if unresolved unknown orders exist in durable ledger.
                  const unresolved =
                    typeof storage.listUnknownOrders === 'function'
                      ? await storage.listUnknownOrders({ mode: 'bitget-demo', limit: 10 })
                      : [];
                  if (unresolved.length > 0) {
                    state.botMeta.pending = 0;
                    stateMutated = true;
                    tickNote = `Đang có ${unresolved.length} lệnh Bitget Demo chưa xác định trạng thái — tạm dừng mở lệnh mới để chờ reconcile.`;
                  } else {
                    const entryCid = `nbe_${state.session}_${state.botMeta.lastBar}_${side > 0 ? 'L' : 'S'}`.slice(0, 64);
                    const execRes = await executionRouter.executeEntry({
                      symbol: state.pair,
                      side,
                      orderType: 'market',
                      qty,
                      price: entry,
                      stopLoss: pos.stop,
                      takeProfit: entry * (1 + side * strat.tp),
                      marginMode: pos.cfg.mode,
                      clientOid: entryCid,
                      quoteTs: quote.ts,
                      source: 'Bot',
                      now,
                    });
                    if (!execRes.ok) {
                      state.botMeta.pending = 0;
                      stateMutated = true;
                      tickNote = execRes.unknownOrder
                        ? `Lệnh mở BOT trên Bitget Demo chưa rõ trạng thái (${entryCid}) — đã ghi nhận UNKNOWN để reconcile, không tự mở lại.`
                        : `Bitget Demo từ chối mở lệnh BOT: ${execRes.message || execRes.error}`;
                      if (typeof storage.appendLog === 'function') {
                        await storage.appendLog(
                          execRes.unknownOrder ? 'RECOVERY' : 'EXECUTION',
                          execRes.unknownOrder ? 'Lệnh BOT Demo UNKNOWN — cần reconcile' : 'Lệnh BOT Demo bị từ chối',
                          `${state.pair} · ${entryCid} · ${execRes.error || 'FAILED'}`,
                          'bad',
                          now
                        ).catch(() => {});
                      }
                    } else {
                      exchangeEntryAccepted = execRes;
                      if (Number.isFinite(Number(execRes.avgPrice)) && Number(execRes.avgPrice) > 0) {
                        pos.entry = Number(execRes.avgPrice);
                        pos.anchor = pos.entry;
                        pos.best = pos.entry;
                        pos.stop = pos.entry * (1 - side * strat.sl);
                      }
                      if (Number.isFinite(Number(execRes.filledQty)) && Number(execRes.filledQty) > 0) {
                        pos.qty = Number(execRes.filledQty);
                        pos.total = pos.qty;
                      }
                      pos.execution = {
                        mode: execRes.mode || 'bitget-demo',
                        ...(execRes.orderId ? { orderId: execRes.orderId } : {}),
                        clientOid: execRes.clientOid || entryCid,
                        status: execRes.status || 'FILLED',
                      };
                      state.positions.Bot = pos;
                      state.cash -= fee;
                      state.botMeta.pending = 0;
                      openedNewOrder = true;
                      pushLog(
                        pos,
                        `Vào đợt 1 (server · Demo${execRes.orderId ? ` ${execRes.orderId}` : ''})`,
                        pos.entry,
                        -fee,
                        pos.qty,
                        fee
                      );
                    }
                  }
                } else {
                  state.positions.Bot = pos;
                  state.cash -= fee;
                  state.botMeta.pending = 0;
                  openedNewOrder = true;
                  pushLog(pos, 'Vào đợt 1 (server)', entry, -fee, qty, fee);
                }
                if (exchangeEntryAccepted && typeof storage.appendLog === 'function' && exchangeEntryAccepted.recovered) {
                  await storage.appendLog(
                    'RECOVERY',
                    'Đã khôi phục lệnh BOT Demo sau timeout',
                    `${state.pair} · ${exchangeEntryAccepted.clientOid} · ${exchangeEntryAccepted.orderId || ''}`,
                    'good',
                    now
                  ).catch(() => {});
                }
              }
            } else {
              state.botMeta.pending = 0;
              stateMutated = true;
              tickNote = sized.reason || 'Vốn khả dụng chung không đủ.';
            }
          }
        }
      }

      // P0.3: Single atomic fenced commit verifying execId + fencingToken + workspace revision!
      // Never report success if commit fails (REVISION_CONFLICT / STALE_FENCING_TOKEN / DATABASE_UNAVAILABLE).
      const logEntry =
        actionsTaken.length > 0 || tickNote
          ? {
              id: `ticklog-${execId}`,
              kind: ownerExpired48h ? 'AUTH' : 'BOT',
              title: `Nhịp server (${reason})`,
              detail: [...actionsTaken, tickNote].filter(Boolean).join(' · '),
              level: tickNote ? 'bad' : 'info',
            }
          : null;

      const commitRes = await storage.commitBotTickAtomic({
        execId,
        fencingToken,
        expectedWorkspaceRevision: workspace.revision,
        stateMutated,
        nextState: stateMutated ? state : null,
        lastError: tickNote,
        nextBotState,
        renewLease: (nextBotState || bot.state) === 'RUNNING',
        recordTick: true,
        logEntry,
        now,
      });
      committed = true;

      if (!commitRes.ok) {
        if (openedNewOrder && isExchangeBacked() && typeof storage.appendLog === 'function') {
          await storage.appendLog(
            'RECOVERY',
            'Lệch trạng thái sau commit BOT Demo — cần reconcile',
            `${state.pair} · ${commitRes.error} · execId=${execId}`,
            'bad',
            now
          ).catch(() => {});
        }
        return {
          ok: false,
          status: commitRes.status || 409,
          error: commitRes.error,
          message: commitRes.message,
          execId,
          fencingToken,
          tradeCommitted: false,
          requiresReconcile: openedNewOrder && isExchangeBacked(),
          bot: commitRes.bot,
          executionHealth: computeBotExecutionHealth(commitRes.bot, now),
        };
      }

      return {
        ok: true,
        skipped: false,
        stateMutated,
        openedNewOrder,
        tradeCommitted: stateMutated,
        actionsTaken,
        tickNote,
        execId,
        fencingToken,
        executionMode: executionRouter ? executionRouter.mode : 'paper',
        targetHit: !!state.targetHit,
        locked: !!state.locked,
        bot: commitRes.bot,
        executionHealth: computeBotExecutionHealth(commitRes.bot, now),
        paperOnly: PAPER_ONLY,
        liveTradingEnabled: LIVE_TRADING_ENABLED,
      };
    } finally {
      if (!committed) {
        await storage.releaseExecutionLock({ execId, fencingToken, now });
      }
    }
  }

  return { runTick };
}
