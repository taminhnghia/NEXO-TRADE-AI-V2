'use strict';
(function (root) {
  // NEXO Trade AI V5.9.2.1 — Live Bitget Market Order Flow (Zero mock data, zero innerHTML).
  // Strictly distinguishes OBSERVED exchange data (order book & fills) from estimated/unavailable metrics.

  function analyzeOrderBook(asks, bids, options = {}) {
    const cleanAsks = (Array.isArray(asks) ? asks : [])
      .map(([p, q]) => [Number(p), Number(q)])
      .filter(([p, q]) => Number.isFinite(p) && p > 0 && Number.isFinite(q) && q >= 0)
      .sort((a, b) => a[0] - b[0]);
    const cleanBids = (Array.isArray(bids) ? bids : [])
      .map(([p, q]) => [Number(p), Number(q)])
      .filter(([p, q]) => Number.isFinite(p) && p > 0 && Number.isFinite(q) && q >= 0)
      .sort((a, b) => b[0] - a[0]);

    const bestAsk = cleanAsks.length ? cleanAsks[0][0] : null;
    const bestBid = cleanBids.length ? cleanBids[0][0] : null;
    const spread = bestAsk != null && bestBid != null ? Math.max(0, bestAsk - bestBid) : null;
    const mid = bestAsk != null && bestBid != null ? (bestAsk + bestBid) / 2 : null;
    const spreadBps = spread != null && mid > 0 ? (spread / mid) * 10000 : null;

    const askVol = cleanAsks.reduce((s, [, q]) => s + q, 0);
    const bidVol = cleanBids.reduce((s, [, q]) => s + q, 0);
    const totalVol = askVol + bidVol;
    const buyRatio = totalVol > 0 ? bidVol / totalVol : null;
    const sellRatio = totalVol > 0 ? askVol / totalVol : null;
    const imbalance = totalVol > 0 ? (bidVol - askVol) / totalVol : null;

    const displayLevels = Math.min(12, Math.max(4, Number(options.levels) || 8));
    const askSlice = cleanAsks.slice(0, displayLevels);
    const bidSlice = cleanBids.slice(0, displayLevels);
    const maxLevelQty = Math.max(1e-9, ...askSlice.map((x) => x[1]), ...bidSlice.map((x) => x[1]));

    // Observed liquidity concentration zones: levels >= 1.8x mean visible level size.
    const allSizes = [...cleanAsks, ...cleanBids].map((x) => x[1]).filter((q) => q > 0);
    const meanSize = allSizes.length ? allSizes.reduce((s, q) => s + q, 0) / allSizes.length : 0;
    const threshold = meanSize * (Number(options.clusterMultiplier) || 1.8);
    const liquidityClusters = [];
    if (meanSize > 0) {
      for (const [price, qty] of cleanAsks) {
        if (qty >= threshold) liquidityClusters.push({ side: 'ask', price, qty, ratioToMean: qty / meanSize, origin: 'OBSERVED' });
      }
      for (const [price, qty] of cleanBids) {
        if (qty >= threshold) liquidityClusters.push({ side: 'bid', price, qty, ratioToMean: qty / meanSize, origin: 'OBSERVED' });
      }
    }
    liquidityClusters.sort((a, b) => b.qty - a.qty);

    return {
      asks: askSlice,
      bids: bidSlice,
      bestAsk,
      bestBid,
      mid,
      spread,
      spreadBps,
      askVol,
      bidVol,
      totalVol,
      buyRatio,
      sellRatio,
      imbalance,
      maxLevelQty,
      meanSize,
      liquidityClusters: liquidityClusters.slice(0, 6),
      observed: true,
    };
  }

  function analyzeFills(fills, baseCvd = 0) {
    const clean = (Array.isArray(fills) ? fills : [])
      .map((f) => ({
        id: String(f?.id || ''),
        price: Number(f?.price),
        size: Number(f?.size),
        side: String(f?.side || '').toLowerCase() === 'buy' ? 'buy' : 'sell',
        ts: Number(f?.ts),
      }))
      .filter((f) => Number.isFinite(f.price) && f.price > 0 && Number.isFinite(f.size) && f.size > 0 && Number.isFinite(f.ts))
      .sort((a, b) => a.ts - b.ts);

    let buyVol = 0;
    let sellVol = 0;
    let cvd = Number.isFinite(baseCvd) ? baseCvd : 0;
    const cvdSeries = [];
    for (const f of clean) {
      if (f.side === 'buy') {
        buyVol += f.size;
        cvd += f.size;
      } else {
        sellVol += f.size;
        cvd -= f.size;
      }
      cvdSeries.push({ ts: f.ts, cvd, side: f.side, size: f.size, price: f.price });
    }
    const totalVol = buyVol + sellVol;
    return {
      tradeCount: clean.length,
      buyVol,
      sellVol,
      totalVol,
      delta: buyVol - sellVol,
      cvd,
      buyRatio: totalVol > 0 ? buyVol / totalVol : null,
      sellRatio: totalVol > 0 ? sellVol / totalVol : null,
      lastTs: clean.length ? clean[clean.length - 1].ts : null,
      cvdSeries,
      observed: true,
    };
  }

  function mergeCvdTracker(tracker, fills) {
    const seen = tracker.seen;
    let added = 0;
    const sorted = (Array.isArray(fills) ? fills : [])
      .filter((f) => f && Number.isFinite(Number(f.size)) && Number(f.size) > 0)
      .slice()
      .sort((a, b) => Number(a.ts) - Number(b.ts));
    for (const f of sorted) {
      const key = f.id ? String(f.id) : `${f.ts}-${f.price}-${f.size}-${f.side}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > 1500) {
        const first = seen.values().next().value;
        seen.delete(first);
      }
      const sz = Number(f.size);
      tracker.sessionCvd += String(f.side).toLowerCase() === 'buy' ? sz : -sz;
      tracker.history.push(tracker.sessionCvd);
      if (tracker.history.length > 60) tracker.history.shift();
      added++;
    }
    return { sessionCvd: tracker.sessionCvd, history: tracker.history.slice(), added };
  }

  root.NexoOrderFlow = { analyzeOrderBook, analyzeFills, mergeCvdTracker };
  if (typeof document === 'undefined') return;

  const $ = (id) => document.getElementById(id);
  const fmtP = (v) =>
    Number.isFinite(Number(v))
      ? Number(v).toLocaleString('en-US', {
          minimumFractionDigits: Number(v) < 1 ? 4 : 2,
          maximumFractionDigits: Number(v) < 1 ? 6 : Number(v) < 100 ? 3 : 2,
        })
      : '—';
  const fmtQ = (v) =>
    Number.isFinite(Number(v))
      ? Number(v).toLocaleString('en-US', {
          minimumFractionDigits: Number(v) < 1 ? 3 : 2,
          maximumFractionDigits: Number(v) < 1 ? 4 : 2,
        })
      : '—';
  const fmtPct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—');
  const fmtSigned = (v) => (Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${fmtQ(v)}` : '—');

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
    if ($('nexoOrderFlowStyles')) return;
    const st = el('style', { id: 'nexoOrderFlowStyles' });
    st.textContent = `
#orderFlowToggle[aria-expanded="true"]{background:#1c4743;border-color:#56bfa8;color:#c9fff0}
#orderFlowDrawer{margin:4px 0 6px;border:1px solid #2e4354;border-radius:8px;background:#0d1824;padding:7px 9px;font-size:11px;color:#d8e7f2;font-variant-numeric:tabular-nums}
.nexo-of-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;padding-bottom:4px;border-bottom:1px solid #233545}
.nexo-of-status{display:inline-flex;align-items:center;gap:5px;font-size:10px;font-weight:700;padding:2px 6px;border-radius:4px;border:1px solid #355064;background:#142535;color:#a8c1d4}
.nexo-of-status.live{border-color:#3a9a80;background:#12332d;color:#8df2d6}
.nexo-of-status.stale{border-color:#9e7a34;background:#332712;color:#f7d586}
.nexo-of-status.err{border-color:#9e4456;background:#361b23;color:#ffa7b6}
.nexo-of-grid{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:8px}
.nexo-of-card{border:1px solid #213444;border-radius:6px;background:#101e2c;padding:6px 7px;min-width:0}
.nexo-of-card h3{margin:0 0 4px;font-size:11px;color:#b8d0e2;display:flex;justify-content:space-between;align-items:center;gap:4px}
.nexo-of-tag{font-size:9px;font-weight:700;padding:1px 4px;border-radius:3px;border:1px solid #355566;color:#93d8c6;background:#102b2a;white-space:nowrap}
.nexo-of-book{display:flex;flex-direction:column;gap:1px;font-size:10.5px}
.nexo-of-row{position:relative;display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:1px 4px;border-radius:2px;overflow:hidden}
.nexo-of-row span{position:relative;z-index:1;white-space:nowrap}
.nexo-of-row span:last-child{text-align:right}
.nexo-of-row .bar{position:absolute;top:0;bottom:0;right:0;z-index:0;opacity:.22}
.nexo-of-row.ask .bar{background:#e12d48}
.nexo-of-row.bid .bar{background:#38c9a8}
.nexo-of-row.ask span:first-child{color:#ff909e}
.nexo-of-row.bid span:first-child{color:#72e8c7}
.nexo-of-spread{text-align:center;font-size:10px;color:#a0b8ca;padding:2px 0;border-top:1px dashed #24394a;border-bottom:1px dashed #24394a;margin:2px 0}
.nexo-of-ratio{display:flex;height:7px;border-radius:4px;overflow:hidden;background:#1e3040;margin:4px 0}
.nexo-of-ratio .buy{background:#38c9a8}
.nexo-of-ratio .sell{background:#e12d48}
.nexo-of-kv{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;margin:4px 0}
.nexo-of-kv div{background:#0c1722;border:1px solid #1e3142;border-radius:4px;padding:3px 5px}
.nexo-of-kv small{display:block;font-size:9.5px;color:#8fa8bc}
.nexo-of-kv strong{font-size:11.5px}
.nexo-of-kv .good{color:#6be0c6}
.nexo-of-kv .bad{color:#ff909e}
.nexo-of-clusters{display:flex;flex-wrap:wrap;gap:3px;margin-top:4px}
.nexo-of-chip{font-size:9.5px;padding:2px 5px;border-radius:4px;border:1px solid #354d60;background:#0d1a26}
.nexo-of-chip.bid{border-color:#2e7d6c;color:#82ebd0}
.nexo-of-chip.ask{border-color:#8a3b49;color:#ffa3b2}
.nexo-of-cvd{width:100%;height:34px;display:block;margin-top:4px;background:#0b1520;border:1px solid #1e3142;border-radius:4px}
.nexo-of-note{margin-top:5px;font-size:9.5px;color:#8fa5b8;line-height:1.35}
.nexo-of-empty{padding:10px;text-align:center;color:#9eb5c6;border:1px dashed #314859;border-radius:6px}
@media(max-width:720px){.nexo-of-grid{grid-template-columns:1fr}}
    `;
    document.head.append(st);
  }

  let open = false;
  let timer = null;
  let fetching = false;
  let lastData = null;
  let lastError = null;
  let activeSymbol = 'ZECUSDT';
  const trackers = new Map();

  function getTracker(symbol) {
    if (!trackers.has(symbol)) trackers.set(symbol, { seen: new Set(), sessionCvd: 0, history: [] });
    return trackers.get(symbol);
  }

  function currentSymbol() {
    return String($('fPair')?.value || $('marketSymbol')?.value || 'ZECUSDT').toUpperCase();
  }

  function isTabVisible() {
    const mq = $('marketQuotesPage');
    return !!(mq && mq.classList.contains('show'));
  }

  function shouldPoll() {
    return open || isTabVisible();
  }

  function paintCvdSpark(canvas, values) {
    if (!canvas || !Array.isArray(values) || values.length < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(120, Math.floor(canvas.getBoundingClientRect().width || 220));
    const h = 34;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    const min = Math.min(0, ...values);
    const max = Math.max(0, ...values);
    const span = Math.max(1e-6, max - min);
    const Y = (v) => 3 + ((max - v) / span) * (h - 6);
    ctx.strokeStyle = '#294052';
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, Y(0));
    ctx.lineTo(w, Y(0));
    ctx.stroke();
    ctx.setLineDash([]);
    const last = values[values.length - 1];
    ctx.strokeStyle = last >= 0 ? '#5adbb9' : '#ff7b8e';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    values.forEach((v, i) => {
      const x = (i / (values.length - 1)) * (w - 2) + 1;
      i === 0 ? ctx.moveTo(x, Y(v)) : ctx.lineTo(x, Y(v));
    });
    ctx.stroke();
  }

  function buildView(symbol) {
    const box = el('div');
    const ageMs = lastData && lastData.symbol === symbol ? Date.now() - lastData.fetchedAt : Infinity;
    const statusClass = lastError ? 'err' : !lastData || lastData.symbol !== symbol ? '' : ageMs <= 12000 ? 'live' : 'stale';
    const statusText = lastError
      ? 'MẤT KẾT NỐI'
      : !lastData || lastData.symbol !== symbol
      ? 'ĐANG TẢI…'
      : ageMs <= 12000
      ? 'TRỰC TIẾP · BITGET V3'
      : 'TRỄ DỮ LIỆU';
    const tsLabel =
      lastData && lastData.symbol === symbol
        ? new Date(lastData.orderbookTs || lastData.fetchedAt).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) + ' ICT'
        : '—';

    box.append(
      el('div', { class: 'nexo-of-head' }, [
        el('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' }, [
          el('strong', { text: `Market Order Flow · ${symbol}` }),
          el('span', { class: `nexo-of-status ${statusClass}`, text: statusText }),
          el('span', { style: 'color:#8fa6b8;font-size:10px', text: `Cập nhật: ${tsLabel}` }),
        ]),
        el('div', { style: 'display:flex;gap:4px' }, [
          el('button', { type: 'button', class: 'btn', style: 'padding:2px 7px;font-size:10px;min-height:22px', text: 'Làm mới', onclick: () => fetchNow(true) }),
          open
            ? el('button', {
                type: 'button',
                class: 'btn',
                style: 'padding:2px 7px;font-size:10px;min-height:22px',
                text: 'Đóng ×',
                onclick: () => setOpen(false),
              })
            : null,
        ]),
      ])
    );

    if (lastError) {
      box.append(
        el('div', { class: 'nexo-of-empty', text: `Không có dữ liệu thật từ Bitget: ${lastError}. Hệ thống không hiển thị số liệu giả.` })
      );
      return box;
    }

    if (!lastData || lastData.symbol !== symbol) {
      box.append(el('div', { class: 'nexo-of-empty', text: 'Đang kết nối dữ liệu Order Book & Fills thật từ Bitget…' }));
      return box;
    }

    const ob = analyzeOrderBook(lastData.asks, lastData.bids, { levels: 6 });
    const fl = analyzeFills(lastData.fills);
    const cvdState = getTracker(symbol);

    const bookCard = el('div', { class: 'nexo-of-card' }, [
      el('h3', {}, [
        el('span', { text: 'Sổ lệnh (Order Book)' }),
        el('span', { class: 'nexo-of-tag', text: 'Quan sát được' }),
      ]),
      el('div', { class: 'nexo-of-book' }, [
        ...ob.asks
          .slice()
          .reverse()
          .map(([p, q]) =>
            el('div', { class: 'nexo-of-row ask' }, [
              el('div', { class: 'bar', style: `width:${Math.min(100, (q / ob.maxLevelQty) * 100).toFixed(1)}%` }),
              el('span', { text: fmtP(p) }),
              el('span', { text: fmtQ(q) }),
            ])
          ),
        el('div', {
          class: 'nexo-of-spread',
          text:
            ob.spread != null
              ? `Spread: ${fmtP(ob.spread)} (${ob.spreadBps.toFixed(2)} bps)`
              : 'Spread: —',
        }),
        ...ob.bids.map(([p, q]) =>
          el('div', { class: 'nexo-of-row bid' }, [
            el('div', { class: 'bar', style: `width:${Math.min(100, (q / ob.maxLevelQty) * 100).toFixed(1)}%` }),
            el('span', { text: fmtP(p) }),
            el('span', { text: fmtQ(q) }),
          ])
        ),
      ]),
    ]);

    const cvdCanvas = el('canvas', { class: 'nexo-of-cvd', 'aria-label': 'Biểu đồ Cumulative Volume Delta' });
    const flowCard = el('div', { class: 'nexo-of-card' }, [
      el('h3', {}, [
        el('span', { text: 'Áp lực mua/bán & Delta/CVD' }),
        el('span', { class: 'nexo-of-tag', text: 'Fills thật' }),
      ]),
      el('div', { style: 'display:flex;justify-content:space-between;font-size:10px;color:#b9d0e0' }, [
        el('span', { text: `Sổ lệnh Mua ${fmtPct(ob.buyRatio)} (${fmtQ(ob.bidVol)})` }),
        el('span', { text: `Bán ${fmtPct(ob.sellRatio)} (${fmtQ(ob.askVol)})` }),
      ]),
      el('div', { class: 'nexo-of-ratio' }, [
        el('div', { class: 'buy', style: `width:${((ob.buyRatio ?? 0.5) * 100).toFixed(1)}%` }),
        el('div', { class: 'sell', style: `width:${((ob.sellRatio ?? 0.5) * 100).toFixed(1)}%` }),
      ]),
      el('div', { class: 'nexo-of-kv' }, [
        el('div', {}, [
          el('small', { text: `Buy Vol (${fl.tradeCount} khớp)` }),
          el('strong', { class: 'good', text: fmtQ(fl.buyVol) }),
        ]),
        el('div', {}, [
          el('small', { text: 'Sell Vol' }),
          el('strong', { class: 'bad', text: fmtQ(fl.sellVol) }),
        ]),
        el('div', {}, [
          el('small', { text: 'Volume Delta (mẫu gần nhất)' }),
          el('strong', { class: fl.delta >= 0 ? 'good' : 'bad', text: fmtSigned(fl.delta) }),
        ]),
        el('div', {}, [
          el('small', { text: 'CVD phiên quan sát' }),
          el('strong', { class: cvdState.sessionCvd >= 0 ? 'good' : 'bad', text: fmtSigned(cvdState.sessionCvd) }),
        ]),
      ]),
      cvdCanvas,
      el('div', { style: 'font-size:10px;color:#a8c1d4;margin-top:5px' }, [
        el('strong', { text: 'Vùng tập trung thanh khoản (Quan sát được ≥ 1.8× TB):' }),
      ]),
      el(
        'div',
        { class: 'nexo-of-clusters' },
        ob.liquidityClusters.length
          ? ob.liquidityClusters.map((z) =>
              el('span', {
                class: `nexo-of-chip ${z.side}`,
                text: `${z.side === 'bid' ? 'BID' : 'ASK'} ${fmtP(z.price)} · ${fmtQ(z.qty)} (${z.ratioToMean.toFixed(1)}×)`,
              })
            )
          : [el('span', { class: 'nexo-of-chip', text: 'Chưa có cụm nổi bật trong độ sâu hiện tại' })]
      ),
    ]);

    box.append(el('div', { class: 'nexo-of-grid' }, [bookCard, flowCard]));
    box.append(
      el('div', {
        class: 'nexo-of-note',
        text: 'Lưu ý minh bạch: Sổ lệnh, Buy/Sell Ratio, Volume Delta và CVD được tính từ dữ liệu Bitget V3 công khai quan sát được. Thanh khoản ẩn / bản đồ thanh lý ước tính KHÔNG được giả lập khi không có nguồn dữ liệu thật.',
      })
    );
    requestAnimationFrame(() => paintCvdSpark(cvdCanvas, cvdState.history));
    return box;
  }

  function render() {
    injectStyles();
    const symbol = currentSymbol();
    const drawer = $('orderFlowDrawer');
    if (drawer) {
      drawer.hidden = !open;
      if (open) drawer.replaceChildren(buildView(symbol));
    }
    const tabMount = $('orderFlowTabMount');
    if (tabMount && isTabVisible()) {
      tabMount.replaceChildren(buildView(symbol));
    }
    const toggle = $('orderFlowToggle');
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
  }

  async function fetchNow(force = false) {
    if (fetching || (!force && !shouldPoll())) return;
    const symbol = currentSymbol();
    if (symbol !== activeSymbol) {
      activeSymbol = symbol;
      lastData = null;
      lastError = null;
    }
    fetching = true;
    try {
      const res = await fetch(`/api/bot?action=orderflow&symbol=${encodeURIComponent(symbol)}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(7000),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || !json.ok || json.observed !== true) {
        throw new Error(json?.message || `HTTP ${res.status}`);
      }
      lastData = json;
      lastError = null;
      mergeCvdTracker(getTracker(symbol), json.fills);
    } catch (err) {
      lastError = err?.message || 'Lỗi kết nối Bitget';
    } finally {
      fetching = false;
      render();
    }
  }

  function syncPolling() {
    if (shouldPoll()) {
      if (!timer) {
        fetchNow(true);
        timer = setInterval(() => fetchNow(false), 3000);
        if (typeof timer === 'object' && typeof timer?.unref === 'function') timer.unref();
      }
    } else if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function setOpen(next) {
    open = !!next;
    render();
    syncPolling();
    window.dispatchEvent(new Event('nexo-layout'));
  }

  function init() {
    injectStyles();
    const toggle = $('orderFlowToggle');
    if (toggle) toggle.addEventListener('click', () => setOpen(!open));
    for (const id of ['fPair', 'marketSymbol']) {
      $(id)?.addEventListener('change', () => {
        activeSymbol = currentSymbol();
        lastData = null;
        lastError = null;
        if (shouldPoll()) fetchNow(true);
        else render();
      });
    }
    document.querySelectorAll('[data-tab]').forEach((b) =>
      b.addEventListener('click', () => setTimeout(() => { render(); syncPolling(); }, 30))
    );
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && timer) {
        clearInterval(timer);
        timer = null;
      } else {
        syncPolling();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window === 'undefined' ? globalThis : window);
