'use strict';
(() => {
  // NEXO Trade AI V5.9.3 — Interactive Chart Trading & AI Position Guardian Overlay.
  // Paper Trading ONLY (LIVE_TRADING_ENABLED = false). Zero innerHTML.
  // Pixel-locked to NexoChartBridge price axis across zoom, pan, resize & timeframe changes.

  const GUARDIAN_LABELS = {
    manual: 'Tự quản lý',
    advisory: 'AI tư vấn',
    auto: 'AI tự động',
  };

  const FRAME_MS_MAP = {
    '1m': 60_000,
    '5m': 300_000,
    '15m': 900_000,
    '30m': 1_800_000,
    '1H': 3_600_000,
    '4H': 14_400_000,
    '1D': 86_400_000,
    '1W': 604_800_000,
  };

  let overlay = null;
  let confirmBar = null;
  let quickBar = null;
  let guardianBox = null;
  let countdownEl = null;
  let livePricePillEl = null;
  let countdownTimer = null;
  let chLineEl = null;
  let chPillEl = null;
  let chHudEl = null;
  let chPointer = null;
  let chRaf = 0;
  let guardianOpen = false;
  let activeDrag = null; // { source, kind: 'sl'|'tp', startPrice, previewPrice }
  let pendingConfirm = null; // { title, detail, onConfirm }
  let quickPrice = null;
  let activeTouchSource = null;

  function syncedNowMs() {
    const offset = Number(window.NexoServerClockOffset);
    return Date.now() + (Number.isFinite(offset) ? offset : 0);
  }

  function candleCloseMs(frame, nowMs, lastClosedBarOpen = null) {
    const step = FRAME_MS_MAP[frame] || FRAME_MS_MAP['15m'];
    if (frame === '1W') {
      // UTC week starts Monday 00:00 UTC (Unix epoch 1970-01-01 was Thursday, offset = 3 days)
      const thuOffset = 3 * 86_400_000;
      const start = Math.floor((nowMs + thuOffset) / step) * step - thuOffset;
      return start + step;
    }
    const base = Math.floor(nowMs / step) * step;
    if (Number.isFinite(lastClosedBarOpen) && lastClosedBarOpen + step > nowMs) {
      return lastClosedBarOpen + step;
    }
    return base + step;
  }

  function formatCountdown(remainMs) {
    const totalSec = Math.max(0, Math.ceil(remainMs / 1000));
    const d = Math.floor(totalSec / 86400);
    const h = Math.floor((totalSec % 86400) / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (d > 0) return `${d}d ${pad(h)}:${pad(m)}:${pad(s)}`;
    if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}`;
    return `${pad(m)}:${pad(s)}`;
  }

  function updateCountdownOnly() {
    if (!countdownEl) return;
    const bridge = window.NexoChartBridge;
    const c = bridge?.coords;
    if (!c || c.offset > 0 || !Number.isFinite(c.mark) || c.mark <= 0) {
      countdownEl.hidden = true;
      return;
    }
    const barsObj = bridge.getBars?.();
    const lastBar = barsObj?.bars?.length ? barsObj.bars[barsObj.bars.length - 1] : null;
    const nowMs = syncedNowMs();
    const closeAt = candleCloseMs(c.frame, nowMs, lastBar?.t ?? null);
    const remainMs = Math.max(0, closeAt - nowMs);
    countdownEl.textContent = formatCountdown(remainMs);
    countdownEl.classList.toggle('warn', remainMs > 0 && remainMs <= 10_000);
    countdownEl.title = `Đóng nến ${c.frame}: ${new Date(closeAt).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} ICT`;
    countdownEl.hidden = false;
  }

  function computeCrosshairMetrics({ price, markPrice, pos = null }) {
    if (!Number.isFinite(price) || price <= 0) return null;
    const vsMarkPct =
      Number.isFinite(markPrice) && markPrice > 0
        ? ((price - markPrice) / markPrice) * 100
        : null;
    if (!pos || !Number.isFinite(pos.entry) || pos.entry <= 0) {
      return { price, vsMarkPct, hasPosition: false };
    }
    const feeRate = Number(pos.cfg?.fee ?? 0.0006);
    const priceMovePct = pos.side * ((price - pos.entry) / pos.entry) * 100;
    const grossPnl = (price - pos.entry) * pos.qty * pos.side;
    const estFee = pos.qty * price * feeRate + pos.qty * pos.entry * feeRate;
    const netPnlUsdt = grossPnl - estFee;
    const margin = Number(pos.margin) > 0 ? Number(pos.margin) : 1;
    const roePct = (netPnlUsdt / margin) * 100;
    return {
      price,
      vsMarkPct,
      hasPosition: true,
      source: pos.source,
      side: pos.side === 1 ? 'LONG' : 'SHORT',
      lev: pos.cfg?.lev || 1,
      entry: pos.entry,
      qty: pos.qty,
      feeEst: estFee,
      priceMovePct, // % biến động giá so với ENTRY (tách biệt với ROE)
      netPnlUsdt,   // P/L USDT ròng sau phí
      roePct,       // % lợi nhuận trên ký quỹ (ROE)
    };
  }

  let touchPressTimer = null;
  let touchPinned = false;

  function rectsOverlap(a, b, pad = 4) {
    return !(
      a.left + a.width + pad <= b.left ||
      b.left + b.width + pad <= a.left ||
      a.top + a.height + pad <= b.top ||
      b.top + b.height + pad <= a.top
    );
  }

  function computeTooltipPlacement({
    anchorX,
    anchorY,
    panelW,
    panelH,
    plotWidth,
    top,
    bottom,
    obstacles = [],
    gap = 14,
  }) {
    const safePlotW = Math.max(panelW + 8, Number(plotWidth) || 320);
    const minX = 4;
    const maxX = Math.max(minX, safePlotW - panelW - 4);
    const minY = Math.max(4, (Number(top) || 0) + 4);
    const maxY = Math.max(minY, (Number(bottom) || 300) - panelH - 4);
    const clampX = (v) => Math.max(minX, Math.min(maxX, v));
    const clampY = (v) => Math.max(minY, Math.min(maxY, v));

    const cursorBox = {
      left: anchorX - 6,
      top: anchorY - 6,
      width: 12,
      height: 12,
    };

    const candidates = [
      // Right-middle of anchor (preferred on desktop)
      { left: clampX(anchorX + gap), top: clampY(anchorY - panelH / 2) },
      // Left-middle of anchor (dodges right price axis & future space)
      { left: clampX(anchorX - gap - panelW), top: clampY(anchorY - panelH / 2) },
      // Above-right / Above-left
      { left: clampX(anchorX + gap), top: clampY(anchorY - panelH - gap) },
      { left: clampX(anchorX - gap - panelW), top: clampY(anchorY - panelH - gap) },
      // Below-right / Below-left
      { left: clampX(anchorX + gap), top: clampY(anchorY + gap) },
      { left: clampX(anchorX - gap - panelW), top: clampY(anchorY + gap) },
      // Opposite corners (fallback for dense screens / mobile)
      { left: minX, top: minY },
      { left: maxX, top: minY },
      { left: minX, top: maxY },
      { left: maxX, top: maxY },
    ];

    let best = candidates[0];
    let bestScore = Infinity;
    for (const cand of candidates) {
      const box = { left: cand.left, top: cand.top, width: panelW, height: panelH };
      let score = 0;
      if (rectsOverlap(box, cursorBox, 2)) score += 10_000;
      for (const ob of obstacles) {
        if (!ob || !(ob.width > 0) || !(ob.height > 0)) continue;
        if (rectsOverlap(box, ob, 4)) score += 500;
      }
      // Prefer candidates closer to the anchor when collision score ties.
      const cx = cand.left + panelW / 2;
      const cy = cand.top + panelH / 2;
      score += Math.hypot(cx - anchorX, cy - anchorY) * 0.01;
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    return { left: Math.round(best.left), top: Math.round(best.top) };
  }

  function collectOverlayObstacles() {
    if (!overlay) return [];
    const or = overlay.getBoundingClientRect();
    const sel = '.nexo-ct-badge, .nexo-ct-fab, .nexo-ct-popover, .nexo-ct-guardian';
    const list = [];
    for (const node of overlay.querySelectorAll(sel)) {
      if (node.hidden) continue;
      const r = node.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) continue;
      list.push({ left: r.left - or.left, top: r.top - or.top, width: r.width, height: r.height });
    }
    return list;
  }

  function hideCrosshair() {
    if (chLineEl) chLineEl.hidden = true;
    if (chPillEl) chPillEl.hidden = true;
    if (chHudEl) chHudEl.hidden = true;
  }

  function paintCrosshair() {
    const bridge = window.NexoChartBridge;
    const c = bridge?.coords;
    if (!chPointer || !c || !overlay || activeDrag) {
      hideCrosshair();
      return;
    }
    const { x, y } = chPointer;
    if (x < 0 || x > c.plotWidth || y < c.top || y > c.bottom) {
      hideCrosshair();
      return;
    }
    const price = yToPrice(y, c);
    if (!Number.isFinite(price) || price <= 0) {
      hideCrosshair();
      return;
    }
    const positions = c.offset > 0 ? [] : bridge.getPositions();
    const m = computeCrosshairMetrics({ price, markPrice: c.mark, pos: positions[0] || null });
    if (!m) {
      hideCrosshair();
      return;
    }
    const candle = window.NexoUnifiedCandle || null;

    if (chLineEl) {
      chLineEl.style.top = `${y}px`;
      chLineEl.hidden = false;
    }
    if (chPillEl) {
      chPillEl.style.top = `${y}px`;
      chPillEl.textContent = fmtP(price);
      chPillEl.hidden = false;
    }
    if (chHudEl) {
      chHudEl.replaceChildren();
      chHudEl.classList.toggle('has-candle', Boolean(candle));
      // Price & % vs Market (always shown anywhere on chart, including future blank space)
      chHudEl.append(
        el('div', { class: 'nexo-ch-row nexo-ch-head' }, [
          el('strong', { text: fmtP(price) }),
          m.vsMarkPct != null
            ? el('span', {
                class: m.vsMarkPct >= 0 ? 'good' : 'bad',
                text: `TT ${m.vsMarkPct >= 0 ? '+' : ''}${m.vsMarkPct.toFixed(2)}%`,
              })
            : null,
        ])
      );

      // Unified closed-candle OHLC / Volume / Turnover when hovering or long-pressing a candle
      if (candle?.bar && candle?.metrics) {
        const b = candle.bar;
        const cm = candle.metrics;
        const baseSym = String(candle.pair || c.pair || 'USDT').replace('USDT', '');
        const chgCls = cm.change > 0 ? 'good' : cm.change < 0 ? 'bad' : '';
        chHudEl.append(
          el('div', { class: 'nexo-ch-sub', text: `${new Date(b.t).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })} · ${candle.frame}${candle.historyOk === false ? ' · cũ' : ''}` }),
          el('div', { class: 'nexo-ch-grid' }, [
            el('span', { text: `Mở ${fmtP(b.o)}` }),
            el('span', { text: `Đóng ${fmtP(b.c)}` }),
            el('span', { text: `Cao ${fmtP(b.h)}` }),
            el('span', { text: `Thấp ${fmtP(b.l)}` }),
          ]),
          el('div', { class: 'nexo-ch-row' }, [
            el('span', { text: 'Biến động:' }),
            el('strong', { class: chgCls, text: `${cm.percent > 0 ? '+' : ''}${Number.isFinite(cm.percent) ? cm.percent.toFixed(2) : '—'}% · R ${Number.isFinite(cm.rangePercent) ? cm.rangePercent.toFixed(2) : '—'}%` }),
          ]),
          el('div', { class: 'nexo-ch-row' }, [
            el('span', { text: 'KL / GT:' }),
            el('span', { text: `${cm.volume == null ? '—' : fmtP(cm.volume)} ${baseSym} · ${cm.turnover == null ? '—' : fmtP(cm.turnover)}` }),
          ])
        );
      }

      // Active position diff / P&L (after fee) / ROE
      if (m.hasPosition) {
        const cls = m.netPnlUsdt >= 0 ? 'good' : 'bad';
        chHudEl.append(
          el('div', { class: 'nexo-ch-sep' }),
          el('div', { class: 'nexo-ch-row' }, [
            el('span', { text: `vs Entry (${m.side} ${m.lev}×):` }),
            el('strong', { class: cls, text: `${m.priceMovePct >= 0 ? '+' : ''}${m.priceMovePct.toFixed(2)}%` }),
          ]),
          el('div', { class: 'nexo-ch-row' }, [
            el('span', { text: 'P/L (sau phí):' }),
            el('strong', { class: cls, text: `${fmtU(m.netPnlUsdt)} USDT` }),
          ]),
          el('div', { class: 'nexo-ch-row' }, [
            el('span', { text: 'ROE ký quỹ:' }),
            el('strong', { class: cls, text: `${m.roePct >= 0 ? '+' : ''}${m.roePct.toFixed(2)}%` }),
          ])
        );
      }

      // Measure actual panel box so collision avoidance never overlaps cursor, edges, axis, or order controls.
      chHudEl.hidden = false;
      const measuredW = chHudEl.offsetWidth || (candle ? 216 : 190);
      const measuredH = chHudEl.offsetHeight || ((candle ? 82 : 24) + (m.hasPosition ? 54 : 0));
      const pos = computeTooltipPlacement({
        anchorX: candle?.priceX ?? x,
        anchorY: y,
        panelW: measuredW,
        panelH: measuredH,
        plotWidth: c.plotWidth,
        top: c.top,
        bottom: c.bottom,
        obstacles: collectOverlayObstacles(),
        gap: 14,
      });
      chHudEl.style.left = `${pos.left}px`;
      chHudEl.style.top = `${pos.top}px`;
    }
  }

  function renderUnifiedTooltip(anchor) {
    if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)) {
      chPointer = { x: anchor.x, y: anchor.y };
    }
    paintCrosshair();
  }

  const fmtP = (v) =>
    Number.isFinite(Number(v))
      ? Number(v).toLocaleString('en-US', {
          minimumFractionDigits: Number(v) < 1 ? 4 : 2,
          maximumFractionDigits: Number(v) < 1 ? 6 : Number(v) < 100 ? 4 : 2,
        })
      : '—';
  const fmtU = (v) => (Number.isFinite(Number(v)) ? `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}` : '—');

  function el(tag, attrs = {}, children = []) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = String(v);
      else if (k === 'text') n.textContent = String(v);
      else if (k === 'style') n.style.cssText = String(v);
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const ch of Array.isArray(children) ? children : [children]) {
      if (ch == null || ch === false) continue;
      n.append(typeof ch === 'string' ? document.createTextNode(ch) : ch);
    }
    return n;
  }

  function injectStyles() {
    if (document.getElementById('nexoChartTradeStyles')) return;
    const st = el('style', { id: 'nexoChartTradeStyles' });
    st.textContent = `
#nexoCtOverlay{position:absolute;inset:0;pointer-events:none;z-index:8;overflow:hidden}
.nexo-ct-line{position:absolute;left:0;right:var(--nexo-axis-w,56px);height:0;border-top:1.5px dashed transparent;pointer-events:none}
.nexo-ct-line.entry{border-top-style:solid;border-top-color:#4f9cf9;pointer-events:auto;height:18px;margin-top:-9px;border-top-width:0;display:flex;align-items:center}
.nexo-ct-line.entry::before{content:'';position:absolute;left:0;right:0;top:9px;border-top:1.5px solid #4f9cf9}
.nexo-ct-line.tp{border-top-color:#26d68f;pointer-events:auto;height:16px;margin-top:-8px;border-top-width:0;cursor:ns-resize;touch-action:none}
.nexo-ct-line.tp::before{content:'';position:absolute;left:0;right:0;top:8px;border-top:1.5px dashed #26d68f}
.nexo-ct-line.sl{border-top-color:#ff6378;pointer-events:auto;height:16px;margin-top:-8px;border-top-width:0;cursor:ns-resize;touch-action:none}
.nexo-ct-line.sl::before{content:'';position:absolute;left:0;right:0;top:8px;border-top:1.5px dashed #ff6378}
.nexo-ct-line.preview::before{border-top-width:2px;border-top-style:dotted}
.nexo-ct-badge{position:relative;z-index:2;display:inline-flex;align-items:center;gap:6px;margin-left:6px;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;background:#0e1d2de8;border:1px solid #4f9cf9;color:#dceeff;white-space:nowrap;pointer-events:auto}
.nexo-ct-badge.hedge{border-color:#e9be72;color:#ffe6a8}
.nexo-ct-badge.bot{border-color:#4f9cf9}
.nexo-ct-badge.manual{border-color:#82d6a5}
.nexo-ct-pnl.good{color:#6be0c6}
.nexo-ct-pnl.bad{color:#ff909e}
.nexo-ct-handle{position:relative;z-index:2;display:inline-flex;align-items:center;gap:4px;margin-left:6px;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;white-space:nowrap;user-select:none}
.nexo-ct-handle.tp{background:#0f3126ee;border:1px solid #26d68f;color:#9ef2db;margin-top:-1px}
.nexo-ct-handle.sl{background:#341821ee;border:1px solid #ff6378;color:#ffb4c0;margin-top:-1px}
.nexo-ct-axis{position:fixed;display:none}
.nexo-ct-pill{position:absolute;right:0;width:var(--nexo-axis-w,56px);text-align:right;padding:1px 5px;font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;border-radius:2px 0 0 2px;transform:translateY(-50%);pointer-events:none;white-space:nowrap;overflow:hidden;box-sizing:border-box}
.nexo-ct-pill.entry{background:#1c4d89;color:#f0f7ff}
.nexo-ct-pill.tp{background:#126946;color:#ecfff7}
.nexo-ct-pill.sl{background:#922536;color:#fff0f2}
.nexo-ct-pill.live{background:#13544e;color:#d6fff6;font-size:10px;line-height:1.15;padding:1px 5px;border:1px solid #49bfa8;border-right:0}
.nexo-ct-countdown{position:absolute;right:0;width:var(--nexo-axis-w,56px);text-align:right;padding:0 5px;height:13px;line-height:13px;font-size:9px;font-weight:700;font-variant-numeric:tabular-nums;border-radius:0 0 0 2px;background:#0d2d2be8;color:#a8e5d8;border:1px solid #2e6b64;border-top:0;border-right:0;pointer-events:none;white-space:nowrap;box-sizing:border-box}
.nexo-ct-countdown.warn{color:#f6cf78;border-color:#8a6a2a;background:#332612ee}
.nexo-ch-line{position:absolute;left:0;right:var(--nexo-axis-w,56px);height:0;border-top:1px dashed #9fc0da80;pointer-events:none;z-index:6}
.nexo-ch-pill{position:absolute;right:0;width:var(--nexo-axis-w,56px);text-align:right;padding:1px 5px;font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;border-radius:2px 0 0 2px;transform:translateY(-50%);background:#2a3f54;color:#edf5ff;border:1px solid #597691;border-right:0;pointer-events:none;z-index:11;white-space:nowrap;overflow:hidden;box-sizing:border-box}
.nexo-ch-hud{position:absolute;z-index:14;pointer-events:none;background:#0c1824f2;border:1px solid #3c586d;border-radius:7px;padding:5px 8px;min-width:150px;max-width:min(228px,calc(100% - var(--nexo-axis-w,56px) - 8px));font-size:10px;line-height:1.35;color:#dceaf4;box-shadow:0 8px 24px #000a;font-variant-numeric:tabular-nums}
.nexo-ch-hud.has-candle{min-width:196px}
.nexo-ch-row{display:flex;justify-content:space-between;align-items:center;gap:8px;white-space:nowrap}
.nexo-ch-head{padding-bottom:2px;margin-bottom:2px;border-bottom:1px solid #2b4254}
.nexo-ch-sub{font-size:9.5px;color:#99b3c7;margin-bottom:2px}
.nexo-ch-grid{display:grid;grid-template-columns:1fr 1fr;gap:1px 8px;font-size:9.5px;color:#c9dce9;margin-bottom:2px}
.nexo-ch-sep{height:1px;background:#2b4254;margin:3px 0}
.nexo-ch-hud .good{color:#6be0c6}
.nexo-ch-hud .bad{color:#ff909e}
.nexo-ct-actions{display:inline-flex;gap:3px;opacity:0;pointer-events:none;transition:opacity .12s}
.nexo-ct-line.entry:hover .nexo-ct-actions,.nexo-ct-line.entry:focus-within .nexo-ct-actions,.nexo-ct-line.entry.touched .nexo-ct-actions{opacity:1;pointer-events:auto}
.nexo-ct-mini{background:#182b39;border:1px solid #486477;color:#eef7fc;border-radius:3px;padding:0 5px;height:16px;font-size:9px;font-weight:700;cursor:pointer}
.nexo-ct-mini:hover{border-color:#6be0c6;color:#8af0cd}
.nexo-ct-mini.danger{background:#471e29;border-color:#9e465a;color:#ffc4ce}
.nexo-ct-popover{position:absolute;left:50%;bottom:28px;transform:translateX(-50%);z-index:20;pointer-events:auto;background:#0e1b29f5;border:1px solid #4a687c;border-radius:8px;padding:8px 10px;box-shadow:0 8px 28px #000b;display:flex;flex-wrap:wrap;align-items:center;gap:6px;max-width:calc(100% - 16px);font-size:11px;color:#e3eff8}
.nexo-ct-popover button{background:#182b39;border:1px solid #405c70;color:#e3eff8;border-radius:5px;padding:4px 8px;font-size:11px;cursor:pointer;font-weight:600}
.nexo-ct-popover button.primary{background:#174c45;border-color:#4ab19c;color:#c9fff0}
.nexo-ct-popover button.short{background:#4a1d28;border-color:#9c4257;color:#ffc4ce}
.nexo-ct-popover input{width:70px;background:#09131d;border:1px solid #354e60;color:#eef6fc;border-radius:4px;padding:3px 5px;font-size:11px}
.nexo-ct-fab{position:absolute;left:8px;bottom:28px;z-index:12;pointer-events:auto;display:flex;gap:4px}
.nexo-ct-fab button{background:#102232dd;border:1px solid #385468;color:#cce2ef;border-radius:5px;padding:3px 7px;font-size:10px;font-weight:600;cursor:pointer}
.nexo-ct-fab button:hover{border-color:#6be0c6;color:#8af0cd}
.nexo-ct-guardian{position:absolute;left:8px;bottom:56px;z-index:19;pointer-events:auto;width:min(330px,calc(100% - 16px));background:#0d1a27f5;border:1px solid #3d596c;border-radius:8px;padding:9px 10px;box-shadow:0 10px 30px #000b;color:#dceaf3;font-size:11px;display:flex;flex-direction:column;gap:6px}
.nexo-ct-g-row{display:flex;justify-content:space-between;align-items:center;gap:6px}
.nexo-ct-g-modes{display:flex;gap:4px}
.nexo-ct-g-modes button{flex:1;background:#142535;border:1px solid #334d5f;color:#c8dce9;border-radius:4px;padding:3px 5px;font-size:10px;cursor:pointer}
.nexo-ct-g-modes button.active{background:#164844;border-color:#53bfa8;color:#c7ffef;font-weight:700}
@media(max-width:650px){.nexo-ct-actions{opacity:1;pointer-events:auto}.nexo-ct-fab{bottom:26px}}
    `;
    document.head.append(st);
  }

  function priceToY(price, c) {
    if (!c || !Number.isFinite(price) || !(c.hi > c.lo)) return null;
    return c.top + ((c.hi - price) / (c.hi - c.lo)) * (c.bottom - c.top);
  }

  function yToPrice(y, c) {
    if (!c || !(c.bottom > c.top)) return null;
    const clamped = Math.max(c.top, Math.min(c.bottom, y));
    return c.hi - ((clamped - c.top) / (c.bottom - c.top)) * (c.hi - c.lo);
  }

  function targetOf(p) {
    if (p.cfg?.manualProtection?.target) return Number(p.cfg.manualProtection.target);
    if (p.stage < 3) return p.entry * (1 + p.side * p.cfg.tp * [1, 1.5, 2][p.stage]);
    return null;
  }

  function stopTag(p) {
    const t = p.stopType || 'HARD_STOP';
    if (t === 'BREAK_EVEN') return 'BE';
    if (t === 'TRAILING') return 'TRAIL';
    return 'HARD';
  }

  function showConfirm(title, detail, onConfirm) {
    pendingConfirm = { title, detail, onConfirm };
    render();
  }

  function closeConfirm() {
    pendingConfirm = null;
    render();
  }

  function renderConfirm() {
    if (confirmBar) {
      confirmBar.remove();
      confirmBar = null;
    }
    if (!pendingConfirm || !overlay) return;
    confirmBar = el('div', { class: 'nexo-ct-popover' }, [
      el('strong', { text: pendingConfirm.title }),
      el('span', { style: 'color:#aac4d6', text: pendingConfirm.detail }),
      el('button', {
        type: 'button',
        class: 'primary',
        text: 'Xác nhận',
        onclick: () => {
          const fn = pendingConfirm.onConfirm;
          pendingConfirm = null;
          render();
          fn();
        },
      }),
      el('button', { type: 'button', text: 'Hủy', onclick: closeConfirm }),
    ]);
    overlay.append(confirmBar);
  }

  function renderQuickOrder(bridge) {
    if (quickBar) {
      quickBar.remove();
      quickBar = null;
    }
    if (quickPrice == null || !overlay) return;
    const acct = bridge.getAccount();
    const cur = bridge.coords?.mark || quickPrice;
    const mIn = el('input', { type: 'number', min: '1', step: '0.5', value: String(Math.min(acct.base, 10)) });
    const levIn = el('input', { type: 'number', min: '1', max: '30', step: '1', value: '5', style: 'width:46px' });
    const slPct = 0.004;
    const tpPct = 0.008;
    const place = (side) => {
      const margin = Number(mIn.value);
      const lev = Math.min(30, Math.max(1, Number(levIn.value) || 5));
      const ref = cur;
      const stop = ref * (1 - side * slPct);
      const target = ref * (1 + side * tpPct);
      const estRisk = margin * lev * (slPct + 0.0012);
      const estGain = margin * lev * (tpPct - 0.0012);
      quickPrice = null;
      showConfirm(
        `Đặt ${side === 1 ? 'LONG' : 'SHORT'} ảo @ ${fmtP(ref)}`,
        `Ký quỹ ${margin} USDT × ${lev}× · SL ${fmtP(stop)} (-${estRisk.toFixed(2)}) · TP ${fmtP(target)} (+${estGain.toFixed(2)})`,
        async () => {
          const res = await bridge.placeOrderAtPrice(side, margin, lev, stop, target, `Đặt từ mức giá biểu đồ ${fmtP(ref)}`);
          if (!res?.ok && res?.message) window.NexoNotify?.push(res.message, 'bad');
        }
      );
    };
    quickBar = el('div', { class: 'nexo-ct-popover' }, [
      el('strong', { text: `Giá ${fmtP(quickPrice)}:` }),
      el('span', { text: 'USDT' }),
      mIn,
      el('span', { text: '×' }),
      levIn,
      el('button', { type: 'button', class: 'primary', text: 'LONG (Entry)', onclick: () => place(1) }),
      el('button', { type: 'button', class: 'short', text: 'SHORT (Entry)', onclick: () => place(-1) }),
      ...((bridge.getPositions() || []).length
        ? [
            el('button', {
              type: 'button',
              text: 'Đặt TP',
              onclick: () => {
                const p0 = bridge.getPositions()[0];
                const tpPrice = quickPrice;
                quickPrice = null;
                showConfirm(
                  `Đặt TP (${p0.source})`,
                  `Đặt TP @ ${fmtP(tpPrice)}`,
                  async () => {
                    const r = await bridge.adjustPosition(p0.source, null, tpPrice);
                    if (!r?.ok && r?.message) window.NexoNotify?.push(r.message, 'bad');
                  }
                );
              },
            }),
            el('button', {
              type: 'button',
              class: 'short',
              text: 'Đặt SL',
              onclick: () => {
                const p0 = bridge.getPositions()[0];
                const slPrice = quickPrice;
                quickPrice = null;
                showConfirm(
                  `Đặt SL (${p0.source})`,
                  `Đặt SL @ ${fmtP(slPrice)}`,
                  async () => {
                    const r = await bridge.adjustPosition(p0.source, slPrice, null);
                    if (!r?.ok && r?.message) window.NexoNotify?.push(r.message, 'bad');
                  }
                );
              },
            }),
          ]
        : []),
      el('button', { type: 'button', text: 'Đóng', onclick: () => { quickPrice = null; render(); } }),
    ]);
    overlay.append(quickBar);
  }

  function renderGuardian(bridge) {
    if (guardianBox) {
      guardianBox.remove();
      guardianBox = null;
    }
    if (!guardianOpen || !overlay || !window.NexoAdaptiveRisk) return;
    const positions = bridge.getPositions();
    const acct = bridge.getAccount();
    const mode = bridge.getGuardianMode();
    const bars = bridge.getBars?.() || { bars: [], ind: null, ms: 900_000 };
    const mark = bridge.coords?.mark || 0;
    const p = positions[0] || null;
    const report = p
      ? window.NexoAdaptiveRisk.evaluatePositionGuardian({
          pos: p,
          exitPrice: mark || p.entry,
          bars: bars.bars,
          d: bars.ind,
          baseMs: bars.ms,
          mode,
          freeCash: acct.cash,
          remainingRiskBudget: Math.max(0, acct.base * 0.02),
          hedgeEnabled: false,
        })
      : {
          mode,
          decision: 'HOLD',
          riskLevel: 'LOW',
          reason: 'Chưa có vị thế đang mở. Smart Hedging mặc định OFF.',
          hedge: null,
        };

    const modeBtns = ['manual', 'advisory', 'auto'].map((m) =>
      el('button', {
        type: 'button',
        class: m === mode ? 'active' : '',
        text: GUARDIAN_LABELS[m],
        onclick: () => {
          bridge.setGuardianMode(m);
          render();
        },
      })
    );

    const riskColor = report.riskLevel === 'HIGH' ? '#ff909e' : report.riskLevel === 'MEDIUM' ? '#f3cb78' : '#7ef0d2';
    guardianBox = el('div', { class: 'nexo-ct-guardian' }, [
      el('div', { class: 'nexo-ct-g-row' }, [
        el('strong', { text: 'AI Position Guardian (V5.9.3)' }),
        el('button', { type: 'button', class: 'nexo-ct-mini', text: '×', onclick: () => { guardianOpen = false; render(); } }),
      ]),
      el('div', { class: 'nexo-ct-g-modes' }, modeBtns),
      el('div', { class: 'nexo-ct-g-row' }, [
        el('span', { text: `Đề xuất: ${report.decision}` }),
        el('strong', { style: `color:${riskColor}`, text: `Rủi ro: ${report.riskLevel}` }),
      ]),
      el('div', { style: 'color:#a9c2d4;line-height:1.35', text: report.reason }),
      report.hedge
        ? el('div', { style: 'color:#95afc1;font-size:10px;border-top:1px solid #263c4c;padding-top:4px', text: `Phòng hộ: ${report.hedge.recommended} (Smart Hedging: OFF)` })
        : null,
    ]);
    overlay.append(guardianBox);
  }

  function startDrag(e, bridge, pos, kind) {
    e.preventDefault();
    e.stopPropagation();
    const wrap = overlay.getBoundingClientRect();
    const c = bridge.coords;
    if (!c) return;
    const startPrice = kind === 'sl' ? pos.stop : targetOf(pos);
    activeDrag = { source: pos.source, kind, startPrice, previewPrice: startPrice };

    const move = (ev) => {
      const y = (ev.clientY ?? ev.touches?.[0]?.clientY) - wrap.top;
      const p = yToPrice(y, c);
      if (Number.isFinite(p) && p > 0) {
        activeDrag.previewPrice = p;
        render();
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const drag = activeDrag;
      activeDrag = null;
      if (!drag || !Number.isFinite(drag.previewPrice) || drag.previewPrice === drag.startPrice) {
        render();
        return;
      }
      const nextP = drag.previewPrice;
      const est = (nextP - pos.entry) * pos.qty * pos.side;
      const feeEst = pos.qty * nextP * Number(pos.cfg?.fee ?? 0.0006) * 2;
      const netEst = est - feeEst;
      showConfirm(
        `Điều chỉnh ${drag.kind.toUpperCase()} (${pos.source})`,
        `${fmtP(drag.startPrice)} → ${fmtP(nextP)} · Dự kiến ${netEst >= 0 ? '+' : ''}${netEst.toFixed(2)} USDT sau phí`,
        async () => {
          const res = await bridge.adjustPosition(
            pos.source,
            drag.kind === 'sl' ? nextP : null,
            drag.kind === 'tp' ? nextP : null
          );
          if (!res?.ok && res?.message) window.NexoNotify?.push(res.message, 'bad');
        }
      );
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function render() {
    const cv = document.getElementById('fChart');
    if (!cv) return;
    const wrap = cv.parentElement;
    if (!wrap) return;
    if (!overlay) {
      injectStyles();
      overlay = el('div', { id: 'nexoCtOverlay', 'aria-label': 'Quản lý lệnh trực tiếp trên biểu đồ' });
      wrap.append(overlay);

      // Shift+Click on chart opens quick ENTRY / TP / SL selector at clicked price
      cv.addEventListener('click', (e) => {
        if (!e.shiftKey) return;
        const bridge = window.NexoChartBridge;
        if (!bridge?.coords) return;
        const r = cv.getBoundingClientRect();
        const price = yToPrice(e.clientY - r.top, bridge.coords);
        if (Number.isFinite(price) && price > 0) {
          quickPrice = price;
          render();
        }
      });

      // Smart Crosshair + Unified Tooltip: desktop hover AND mobile long-press (350ms), zero canvas redraws.
      const clearTouchTimer = () => {
        if (touchPressTimer) {
          clearTimeout(touchPressTimer);
          touchPressTimer = null;
        }
      };
      const onPointerMove = (e) => {
        const r = cv.getBoundingClientRect();
        chPointer = { x: e.clientX - r.left, y: e.clientY - r.top };
        if (e.pointerType === 'touch') {
          clearTouchTimer();
          if (!touchPinned) return;
        }
        if (!chRaf) {
          chRaf = requestAnimationFrame(() => {
            chRaf = 0;
            paintCrosshair();
          });
        }
      };
      cv.addEventListener('pointermove', onPointerMove, { passive: true });
      cv.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'touch') return;
        clearTouchTimer();
        const r = cv.getBoundingClientRect();
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        touchPressTimer = setTimeout(() => {
          touchPinned = true;
          chPointer = { x: px, y: py };
          paintCrosshair();
        }, 350);
      }, { passive: true });
      cv.addEventListener('pointerup', (e) => {
        clearTouchTimer();
        if (e.pointerType === 'touch' && touchPinned) {
          setTimeout(() => {
            touchPinned = false;
            chPointer = null;
            hideCrosshair();
          }, 1600);
        }
      }, { passive: true });
      cv.addEventListener('pointercancel', () => {
        clearTouchTimer();
        touchPinned = false;
      }, { passive: true });
      cv.addEventListener('pointerleave', () => {
        clearTouchTimer();
        touchPinned = false;
        chPointer = null;
        hideCrosshair();
      });
    }

    const bridge = window.NexoChartBridge;
    overlay.replaceChildren();
    if (!bridge || !bridge.coords) return;

    const c = bridge.coords;
    const axisW = Number.isFinite(c.axisWidth) ? c.axisWidth : 56;
    overlay.style.setProperty('--nexo-axis-w', `${axisW}px`);
    const positions = c.offset > 0 ? [] : bridge.getPositions();
    const mark = c.mark;
    const pillItems = [];

    // Compact bottom-left controls (always light, never crowds candles)
    overlay.append(
      el('div', { class: 'nexo-ct-fab' }, [
        el('button', {
          type: 'button',
          text: 'Đặt lệnh giá',
          onclick: () => {
            quickPrice = quickPrice ? null : (mark || (c.hi + c.lo) / 2);
            render();
          },
        }),
        el('button', {
          type: 'button',
          text: `AI Guardian · ${GUARDIAN_LABELS[bridge.getGuardianMode()] || 'AI tư vấn'}`,
          onclick: () => {
            guardianOpen = !guardianOpen;
            render();
          },
        }),
      ])
    );

    for (const p of positions) {
      const yEntry = priceToY(p.entry, c);
      const slVal = activeDrag?.source === p.source && activeDrag.kind === 'sl' ? activeDrag.previewPrice : p.stop;
      const tpBase = targetOf(p);
      const tpVal = activeDrag?.source === p.source && activeDrag.kind === 'tp' ? activeDrag.previewPrice : tpBase;
      const ySl = priceToY(slVal, c);
      const yTp = tpVal != null ? priceToY(tpVal, c) : null;
      const pnl = Number.isFinite(mark) && mark > 0 ? (mark - p.entry) * p.qty * p.side : null;
      const roe = pnl !== null && p.margin > 0 ? (pnl / p.margin) * 100 : null;
      const srcClass = p.source === 'Bot' ? 'bot' : p.source === 'Hedge' ? 'hedge' : 'manual';
      const srcLabel = p.source === 'Bot' ? 'BOT' : p.source === 'Hedge' ? 'HEDGE' : 'THỦ CÔNG';

      // TP line (draggable)
      if (yTp != null && yTp >= c.top && yTp <= c.bottom) {
        const isPrev = activeDrag?.source === p.source && activeDrag.kind === 'tp';
        const gain = (tpVal - p.entry) * p.qty * p.side - p.qty * tpVal * Number(p.cfg?.fee ?? 0.0006) * 2;
        const tpLine = el(
          'div',
          {
            class: `nexo-ct-line tp${isPrev ? ' preview' : ''}`,
            style: `top:${yTp}px`,
            onpointerdown: (ev) => startDrag(ev, bridge, p, 'tp'),
          },
          [
            el('span', {
              class: 'nexo-ct-handle tp',
              text: `${srcLabel} TP · ${fmtU(gain)} USDT ⇅`,
            }),
          ]
        );
        const pillNode = el('div', { class: 'nexo-ct-pill tp', style: `top:${yTp}px`, text: fmtP(tpVal) });
        overlay.append(tpLine, pillNode);
        pillItems.push({ y: yTp, priority: 2, heightAfter: 16, node: pillNode });
      }

      // SL line (draggable, auto-updates with Trailing Stop)
      if (ySl != null && ySl >= c.top && ySl <= c.bottom) {
        const isPrev = activeDrag?.source === p.source && activeDrag.kind === 'sl';
        const risk = (slVal - p.entry) * p.qty * p.side - p.qty * slVal * Number(p.cfg?.fee ?? 0.0006) * 2;
        const slLine = el(
          'div',
          {
            class: `nexo-ct-line sl${isPrev ? ' preview' : ''}`,
            style: `top:${ySl}px`,
            onpointerdown: (ev) => startDrag(ev, bridge, p, 'sl'),
          },
          [
            el('span', {
              class: 'nexo-ct-handle sl',
              text: `${srcLabel} SL (${stopTag(p)}) · ${fmtU(risk)} USDT ⇅`,
            }),
          ]
        );
        const pillNode = el('div', { class: 'nexo-ct-pill sl', style: `top:${ySl}px`, text: fmtP(slVal) });
        overlay.append(slLine, pillNode);
        pillItems.push({ y: ySl, priority: 2, heightAfter: 16, node: pillNode });
      }

      // ENTRY line + live P/L + ROE + hover/tap Close actions
      if (yEntry != null && yEntry >= c.top && yEntry <= c.bottom) {
        const entryLine = el(
          'div',
          {
            class: `nexo-ct-line entry${activeTouchSource === p.source ? ' touched' : ''}`,
            style: `top:${yEntry}px`,
            onclick: () => {
              activeTouchSource = activeTouchSource === p.source ? null : p.source;
              render();
            },
          },
          [
            el('div', { class: `nexo-ct-badge ${srcClass}` }, [
              el('span', { text: `${srcLabel} ${p.side === 1 ? 'LONG' : 'SHORT'} ${p.cfg?.lev || 1}×` }),
              el('span', {
                class: `nexo-ct-pnl ${pnl == null ? '' : pnl >= 0 ? 'good' : 'bad'}`,
                text: pnl == null ? '—' : `${fmtU(pnl)} (${roe >= 0 ? '+' : ''}${roe.toFixed(1)}%)`,
              }),
              el('span', { class: 'nexo-ct-actions' }, [
                el('button', {
                  type: 'button',
                  class: 'nexo-ct-mini',
                  text: '50%',
                  title: 'Đóng một phần (mở bảng chọn tỷ lệ / khối lượng)',
                  onclick: (ev) => {
                    ev.stopPropagation();
                    if (window.NexoPositionClose?.open) {
                      window.NexoPositionClose.open({ source: p.source, mode: 'single', defaultRatio: 0.5 });
                      return;
                    }
                    showConfirm(
                      `Đóng 50% (${srcLabel})`,
                      `Giá tham chiếu ${fmtP(mark)} · P/L dự kiến ${fmtU((pnl || 0) * 0.5)} USDT`,
                      async () => { const r=await bridge.closePosition(p.source, 0.5, 'Đóng 50% trực tiếp trên biểu đồ'); if(!r?.ok)window.NexoNotify?.push(r?.message||'Không thể đóng vị thế.','bad'); }
                    );
                  },
                }),
                el('button', {
                  type: 'button',
                  class: 'nexo-ct-mini danger',
                  text: 'Đóng',
                  title: 'Mở bảng đóng lệnh linh hoạt (Market / Limit / Nhóm)',
                  onclick: (ev) => {
                    ev.stopPropagation();
                    if (window.NexoPositionClose?.open) {
                      window.NexoPositionClose.open({ source: p.source, mode: 'single', defaultRatio: 1 });
                      return;
                    }
                    showConfirm(
                      `Đóng 100% (${srcLabel})`,
                      `Giá tham chiếu ${fmtP(mark)} · P/L dự kiến ${fmtU(pnl || 0)} USDT`,
                      async () => { const r=await bridge.closePosition(p.source, 1, 'Đóng toàn bộ trực tiếp trên biểu đồ'); if(!r?.ok)window.NexoNotify?.push(r?.message||'Không thể đóng vị thế.','bad'); }
                    );
                  },
                }),
              ]),
            ]),
          ]
        );
        const pillNode = el('div', { class: 'nexo-ct-pill entry', style: `top:${yEntry}px`, text: fmtP(p.entry) });
        overlay.append(entryLine, pillNode);
        pillItems.push({ y: yEntry, priority: 3, heightAfter: 16, node: pillNode });
      }
    }

    // TradingView-style live price pill + Candle Countdown right below on the right axis.
    // Resolves vertical collisions across ENTRY / TP / SL / live price + countdown so nothing overlaps.
    livePricePillEl = null;
    countdownEl = null;
    if (c.offset <= 0 && Number.isFinite(mark) && mark > 0) {
      const yMark = priceToY(mark, c);
      if (yMark != null && yMark >= c.top && yMark <= c.bottom) {
        livePricePillEl = el('div', { class: 'nexo-ct-pill live', style: `top:${yMark}px`, text: fmtP(mark) });
        countdownEl = el('div', { class: 'nexo-ct-countdown', style: `top:${yMark + 7}px`, 'aria-live': 'off' });
        overlay.append(livePricePillEl, countdownEl);
        pillItems.push({ y: yMark, priority: 5, heightAfter: 29, node: livePricePillEl, countdown: countdownEl });
      }
    }

    // Apply collision-free vertical positions for all right-axis pills (live+countdown stays tightly grouped).
    const maxPillY = Math.max(c.top + 8, c.bottom - 14);
    const resolved = window.NexoLayoutState?.resolveAxisPills
      ? window.NexoLayoutState.resolveAxisPills(pillItems, 16, c.top + 8, maxPillY)
      : pillItems.map((it) => ({ ...it, resolvedY: it.y }));
    for (const item of resolved) {
      item.node.style.top = `${item.resolvedY}px`;
      if (item.countdown) {
        item.countdown.style.top = `${Math.min(c.bottom - 13, item.resolvedY + 7)}px`;
      }
    }
    if (countdownEl) updateCountdownOnly();

    if (!countdownTimer) {
      countdownTimer = setInterval(updateCountdownOnly, 1000);
      if (typeof countdownTimer === 'object' && typeof countdownTimer?.unref === 'function') countdownTimer.unref();
    }

    // Smart Crosshair elements (kept outside position loops so cursor always works even in future space)
    chLineEl = el('div', { class: 'nexo-ch-line', hidden: true });
    chPillEl = el('div', { class: 'nexo-ch-pill', hidden: true });
    chHudEl = el('div', { class: 'nexo-ch-hud', hidden: true });
    overlay.append(chLineEl, chPillEl, chHudEl);
    if (chPointer) paintCrosshair();

    renderGuardian(bridge);
    renderQuickOrder(bridge);
    renderConfirm();
  }

  window.NexoChartTrading = {
    render,
    formatCountdown,
    candleCloseMs,
    updateCountdownOnly,
    computeCrosshairMetrics,
    computeTooltipPlacement,
    renderUnifiedTooltip,
  };
  window.addEventListener('resize', render);
  window.addEventListener('nexo-layout', render);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    setTimeout(render, 200);
  }
})();
