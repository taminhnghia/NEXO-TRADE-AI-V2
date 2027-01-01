'use strict';
(function () {
  // Pure helpers for Advanced Position Close (Reduce-Only, zero innerHTML, works in Node tests).
  function previewClose(pos, execPrice, opts = {}) {
    if (!pos || !Number.isFinite(Number(pos.qty)) || Number(pos.qty) <= 0) return null;
    const price = Number(execPrice);
    if (!Number.isFinite(price) || price <= 0) return null;
    const posQty = Number(pos.qty);
    const entry = Number(pos.entry);
    const margin = Number(pos.margin);
    const side = Number(pos.side) === -1 ? -1 : 1;
    const feeRate = Number.isFinite(Number(pos.cfg?.fee)) ? Number(pos.cfg.fee) : 0.0006;

    const hasQty = opts.qty !== undefined && opts.qty !== null && opts.qty !== '';
    let requestedQty = posQty;
    if (hasQty) {
      const parsed = Number(opts.qty);
      if (!Number.isFinite(parsed) || parsed <= 0) return null;
      requestedQty = parsed;
    } else {
      const r = Number(opts.ratio ?? 1);
      if (!Number.isFinite(r) || r <= 0) return null;
      requestedQty = posQty * Math.min(1, r);
    }

    // Strict Reduce-Only clamp: closing quantity can never exceed open position size.
    const clamped = requestedQty > posQty;
    const closedFull = requestedQty >= posQty - 1e-9 || posQty - requestedQty < 1e-9;
    const closeQty = closedFull ? posQty : Math.min(requestedQty, posQty);
    const closeRatio = Math.min(1, closeQty / posQty);
    const fee = price * closeQty * feeRate;
    const grossPnl = (price - entry) * closeQty * side;
    const netPnl = grossPnl - fee;
    const releasedMargin = closedFull ? margin : margin * closeRatio;
    const remainingQty = closedFull ? 0 : Math.max(0, posQty - closeQty);
    const remainingPct = closedFull ? 0 : Math.max(0, (1 - closeRatio) * 100);
    const remainingMargin = closedFull ? 0 : Math.max(0, margin - releasedMargin);
    const roe = releasedMargin > 0 ? (netPnl / releasedMargin) * 100 : 0;

    return {
      source: pos.source,
      side,
      execPrice: price,
      posQty,
      closeQty,
      closeRatio,
      grossPnl,
      fee,
      netPnl,
      roe,
      releasedMargin,
      remainingQty,
      remainingPct,
      remainingMargin,
      closedFull,
      clamped,
      reduceOnly: true,
    };
  }

  function execPriceFor(pos, quote) {
    if (!pos || !quote) return NaN;
    if (typeof quote === 'number') return quote;
    const px = Number(pos.side) === 1 ? Number(quote.b ?? quote.p ?? quote.mark) : Number(quote.a ?? quote.p ?? quote.mark);
    return Number.isFinite(px) && px > 0 ? px : NaN;
  }

  function filterGroupPositions(positions, group, quote) {
    const g = String(group || '').toUpperCase();
    if (!Array.isArray(positions) || !['LONG', 'SHORT', 'PROFIT', 'LOSS', 'ALL'].includes(g)) return [];
    const out = [];
    for (const p of positions) {
      if (!p || !(Number(p.qty) > 0)) continue;
      const px = execPriceFor(p, quote);
      const feeRate = Number.isFinite(Number(p.cfg?.fee)) ? Number(p.cfg.fee) : 0.0006;
      const netPnl = Number.isFinite(px) ? (px - Number(p.entry)) * Number(p.qty) * Number(p.side) - px * Number(p.qty) * feeRate : NaN;
      const match =
        g === 'ALL' ||
        (g === 'LONG' && Number(p.side) === 1) ||
        (g === 'SHORT' && Number(p.side) === -1) ||
        (g === 'PROFIT' && Number.isFinite(netPnl) && netPnl > 0) ||
        (g === 'LOSS' && Number.isFinite(netPnl) && netPnl < 0);
      if (match) out.push(p);
    }
    return out;
  }

  function previewGroupClose(positions, group, quote) {
    const matched = filterGroupPositions(positions, group, quote);
    let totalNetPnl = 0;
    let totalFee = 0;
    let totalReleasedMargin = 0;
    const items = [];
    for (const p of matched) {
      const px = execPriceFor(p, quote);
      const prev = previewClose(p, px, { ratio: 1 });
      if (!prev) continue;
      items.push(prev);
      totalNetPnl += prev.netPnl;
      totalFee += prev.fee;
      totalReleasedMargin += prev.releasedMargin;
    }
    return {
      group: String(group || '').toUpperCase(),
      count: items.length,
      items,
      totalNetPnl,
      totalFee,
      totalReleasedMargin,
      reduceOnly: true,
    };
  }

  function shouldTriggerLimitClose(order, quote) {
    if (!order || order.reduceOnly === false || !quote) return false;
    const limitPrice = Number(order.limitPrice);
    if (!Number.isFinite(limitPrice) || limitPrice <= 0) return false;
    if (Number(order.side) === 1) {
      // Closing a LONG via Limit Sell triggers when market bid reaches/exceeds limit price.
      const bid = Number(quote.b ?? quote.p);
      return Number.isFinite(bid) && bid >= limitPrice;
    }
    if (Number(order.side) === -1) {
      // Closing a SHORT via Limit Buy triggers when market ask drops to/below limit price.
      const ask = Number(quote.a ?? quote.p);
      return Number.isFinite(ask) && ask <= limitPrice;
    }
    return false;
  }

  function makeCloseId(prefix = 'cls') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  // Browser UI controller (compact modal, hidden by default, zero innerHTML).
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = { previewClose, filterGroupPositions, previewGroupClose, shouldTriggerLimitClose };
    }
    return;
  }

  const state = {
    open: false,
    mode: 'single',
    source: 'Thủ công',
    orderType: 'market',
    ratio: 1,
    customQty: '',
    limitPrice: '',
    group: 'ALL',
    error: '',
    lastFocused: null,
  };

  let backdrop = null;
  let stylesInjected = false;

  const fmtP = (n) => (Number.isFinite(n) ? Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 6 : 4 }) : '—');
  const fmtQ = (n) => (Number.isFinite(n) ? Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 6 }) : '—');
  const fmtU = (n) => (Number.isFinite(n) ? `${n >= 0 ? '+' : ''}${Number(n).toFixed(2)}` : '—');
  const fmtMoney = (n) => (Number.isFinite(n) ? Number(n).toFixed(2) : '—');
  const srcLabel = (s) => (s === 'Bot' ? 'BOT' : s === 'Hedge' ? 'HEDGE' : 'THỦ CÔNG');

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'text') node.textContent = String(v);
      else if (k === 'class') node.className = String(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'value') node.value = String(v);
      else if (k === 'disabled' && v) node.disabled = true;
      else node.setAttribute(k, String(v));
    }
    for (const ch of Array.isArray(children) ? children : [children]) {
      if (ch == null || ch === false) continue;
      node.append(typeof ch === 'string' ? document.createTextNode(ch) : ch);
    }
    return node;
  }

  function injectStyles() {
    if (stylesInjected) return;
    stylesInjected = true;
    const style = document.createElement('style');
    style.textContent = `
      .nexo-pc-backdrop{position:fixed;inset:0;z-index:80;background:rgba(4,9,15,.68);display:flex;align-items:center;justify-content:center;padding:12px}
      .nexo-pc-backdrop[hidden]{display:none!important}
      .nexo-pc-modal{width:min(420px,100%);max-height:min(90dvh,640px);overflow-y:auto;background:#0e1b26;border:1px solid #2b4457;border-radius:10px;box-shadow:0 18px 46px rgba(0,0,0,.55);padding:12px;color:#e6eef6;font:12px system-ui,sans-serif;display:flex;flex-direction:column;gap:9px}
      .nexo-pc-head{display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #1e3242;padding-bottom:7px}
      .nexo-pc-head strong{font-size:13px;letter-spacing:.01em}
      .nexo-pc-sub{font-size:10px;color:#7ef0d2;font-weight:600}
      .nexo-pc-x{background:#182938;border:1px solid #30495d;color:#cfe0ed;border-radius:6px;width:28px;height:28px;font-size:17px;line-height:1;cursor:pointer}
      .nexo-pc-tabs,.nexo-pc-ratios,.nexo-pc-groups{display:flex;gap:5px;flex-wrap:wrap}
      .nexo-pc-tabs button,.nexo-pc-ratios button,.nexo-pc-groups button,.nexo-pc-type button{flex:1 1 auto;min-height:30px;padding:4px 8px;border-radius:6px;border:1px solid #2b4457;background:#132331;color:#c9dbe8;font-size:11px;font-weight:600;cursor:pointer}
      .nexo-pc-tabs button.active,.nexo-pc-ratios button.active,.nexo-pc-groups button.active,.nexo-pc-type button.active{background:#1e3f52;border-color:#68d9c5;color:#8cf5e1}
      .nexo-pc-type{display:flex;gap:5px}
      .nexo-pc-field{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#9eb5c6}
      .nexo-pc-field input,.nexo-pc-field select{width:100%;box-sizing:border-box;min-height:32px;border-radius:6px;border:1px solid #2d475a;background:#09131c;color:#eef6fc;padding:4px 8px;font:12px system-ui,sans-serif;font-variant-numeric:tabular-nums}
      .nexo-pc-row{display:flex;gap:8px;align-items:end}
      .nexo-pc-row > *{flex:1 1 0}
      .nexo-pc-preview{background:#09141e;border:1px solid #213748;border-radius:8px;padding:8px 10px;display:grid;grid-template-columns:1fr auto;gap:4px 10px;font-variant-numeric:tabular-nums}
      .nexo-pc-preview span{color:#96aec0}
      .nexo-pc-preview strong{text-align:right;color:#e6eef6}
      .nexo-pc-preview strong.good{color:#6be0c6}
      .nexo-pc-preview strong.bad{color:#ff909e}
      .nexo-pc-note{font-size:10px;color:#8da6b8;line-height:1.35}
      .nexo-pc-err{font-size:11px;color:#ff909e;background:#3a1720;border:1px solid #753042;border-radius:6px;padding:5px 8px}
      .nexo-pc-pending{border-top:1px solid #1f3343;padding-top:7px;display:flex;flex-direction:column;gap:4px}
      .nexo-pc-pending-row{display:flex;align-items:center;justify-content:space-between;gap:6px;background:#101f2c;border:1px solid #253b4c;border-radius:6px;padding:5px 7px;font-size:11px}
      .nexo-pc-pending-row button{background:#3a1b24;border:1px solid #7a3548;color:#ffb4bf;border-radius:5px;padding:3px 8px;font-size:10px;cursor:pointer}
      .nexo-pc-foot{display:flex;gap:6px;padding-top:2px}
      .nexo-pc-foot button{flex:1 1 0;min-height:36px;border-radius:7px;font-size:12px;font-weight:700;cursor:pointer;border:1px solid #30495d;background:#162837;color:#dbe8f2}
      .nexo-pc-foot button.danger{background:#a5243b;border-color:#d94a62;color:#fff}
      .nexo-pc-foot button.limit{background:#185566;border-color:#53cbe0;color:#effcff}
      .nexo-pc-foot button:disabled{opacity:.45;cursor:not-allowed}
      @media(max-width:650px){.nexo-pc-backdrop{align-items:flex-end;padding:0}.nexo-pc-modal{width:100%;border-radius:14px 14px 0 0;padding:14px 14px calc(14px + env(safe-area-inset-bottom,0px))}}
    `;
    document.head.append(style);
  }

  function getBridge() {
    return window.NexoChartBridge || null;
  }

  function getQuote(bridge) {
    if (window.NexoQuote && bridge?.coords?.pair && window.NexoQuote.symbol === bridge.coords.pair) {
      return window.NexoQuote;
    }
    const m = bridge?.coords?.mark;
    return Number.isFinite(m) && m > 0 ? { p: m, b: m, a: m, mark: m } : null;
  }

  function ensureBackdrop() {
    if (backdrop) return backdrop;
    injectStyles();
    backdrop = el('div', {
      class: 'nexo-pc-backdrop',
      id: 'nexoPositionCloseModal',
      hidden: true,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Đóng lệnh nâng cao',
      onclick: (ev) => {
        if (ev.target === backdrop) closeModal();
      },
    });
    document.body.append(backdrop);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && state.open) closeModal();
    });
    return backdrop;
  }

  function closeModal() {
    state.open = false;
    state.error = '';
    if (backdrop) backdrop.hidden = true;
    if (state.lastFocused && typeof state.lastFocused.focus === 'function') {
      try { state.lastFocused.focus(); } catch {}
    }
    state.lastFocused = null;
  }

  function openModal(opts = {}) {
    const bridge = getBridge();
    const positions = bridge?.getPositions?.() || [];
    state.lastFocused = document.activeElement;
    state.error = '';
    state.mode = opts.mode === 'group' ? 'group' : 'single';
    state.orderType = opts.orderType === 'limit' ? 'limit' : 'market';
    state.ratio = Number.isFinite(Number(opts.defaultRatio)) && Number(opts.defaultRatio) > 0 ? Math.min(1, Number(opts.defaultRatio)) : 1;
    state.customQty = '';
    state.group = ['LONG', 'SHORT', 'PROFIT', 'LOSS', 'ALL'].includes(String(opts.group || '').toUpperCase())
      ? String(opts.group).toUpperCase()
      : 'ALL';

    if (opts.source && positions.some((p) => p.source === opts.source)) {
      state.source = opts.source;
    } else if (positions.length) {
      state.source = positions[0].source;
    }

    const q = getQuote(bridge);
    const activePos = positions.find((p) => p.source === state.source) || positions[0];
    const refPx = execPriceFor(activePos, q);
    state.limitPrice = Number.isFinite(refPx) ? String(refPx) : '';

    state.open = true;
    ensureBackdrop().hidden = false;
    render();
  }

  function render() {
    if (!state.open || !backdrop) return;
    const bridge = getBridge();
    const positions = bridge?.getPositions?.() || [];
    const quote = getQuote(bridge);
    const pending = bridge?.getPendingCloseOrders?.() || [];
    const selectedPos = positions.find((p) => p.source === state.source) || positions[0] || null;
    if (selectedPos) state.source = selectedPos.source;

    const modal = el('div', { class: 'nexo-pc-modal' }, [
      el('div', { class: 'nexo-pc-head' }, [
        el('div', {}, [
          el('strong', { text: 'Đóng lệnh linh hoạt' }),
          el('div', { class: 'nexo-pc-sub', text: 'REDUCE-ONLY · PAPER TRADING' }),
        ]),
        el('button', { type: 'button', class: 'nexo-pc-x', 'aria-label': 'Đóng hộp thoại', text: '×', onclick: closeModal }),
      ]),
      el('div', { class: 'nexo-pc-tabs' }, [
        el('button', {
          type: 'button',
          class: state.mode === 'single' ? 'active' : '',
          text: 'Vị thế hiện tại',
          onclick: () => { state.mode = 'single'; state.error = ''; render(); },
        }),
        el('button', {
          type: 'button',
          class: state.mode === 'group' ? 'active' : '',
          text: `Đóng theo nhóm (${positions.length})`,
          onclick: () => { state.mode = 'group'; state.error = ''; render(); },
        }),
      ]),
    ]);

    if (state.mode === 'single') {
      if (!selectedPos) {
        modal.append(el('div', { class: 'nexo-pc-note', text: 'Không có vị thế nào đang mở.' }));
      } else {
        if (positions.length > 1) {
          modal.append(
            el('label', { class: 'nexo-pc-field' }, [
              el('span', { text: 'Vị thế' }),
              el(
                'select',
                {
                  onchange: (ev) => {
                    state.source = ev.target.value;
                    state.customQty = '';
                    const np = positions.find((x) => x.source === state.source);
                    const rp = execPriceFor(np, quote);
                    if (Number.isFinite(rp)) state.limitPrice = String(rp);
                    render();
                  },
                },
                positions.map((p) => {
                  const opt = el('option', { value: p.source, text: `${srcLabel(p.source)} · ${p.side === 1 ? 'LONG' : 'SHORT'} · KL ${fmtQ(p.qty)}` });
                  if (p.source === selectedPos.source) opt.selected = true;
                  return opt;
                })
              ),
            ])
          );
        } else {
          modal.append(
            el('div', {
              class: 'nexo-pc-note',
              text: `${srcLabel(selectedPos.source)} · ${selectedPos.side === 1 ? 'LONG' : 'SHORT'} ${selectedPos.cfg?.lev || 1}× · Entry ${fmtP(selectedPos.entry)} · SL ${fmtP(selectedPos.stop)} · KL ${fmtQ(selectedPos.qty)}`,
            })
          );
        }

        // Order type: Market vs Limit (Reduce-Only)
        modal.append(
          el('div', { class: 'nexo-pc-type' }, [
            el('button', {
              type: 'button',
              class: state.orderType === 'market' ? 'active' : '',
              text: 'Market',
              onclick: () => { state.orderType = 'market'; state.error = ''; render(); },
            }),
            el('button', {
              type: 'button',
              class: state.orderType === 'limit' ? 'active' : '',
              text: 'Limit (Reduce-Only)',
              onclick: () => {
                state.orderType = 'limit';
                if (!state.limitPrice) {
                  const rp = execPriceFor(selectedPos, quote);
                  if (Number.isFinite(rp)) state.limitPrice = String(rp);
                }
                state.error = '';
                render();
              },
            }),
          ])
        );

        // Ratio presets
        modal.append(
          el('div', { class: 'nexo-pc-ratios' }, [0.25, 0.5, 0.75, 1].map((r) =>
            el('button', {
              type: 'button',
              class: !state.customQty && Math.abs(state.ratio - r) < 0.001 ? 'active' : '',
              text: `${Math.round(r * 100)}%`,
              onclick: () => { state.ratio = r; state.customQty = ''; state.error = ''; render(); },
            })
          ))
        );

        // Custom quantity & optional limit price
        const qtyInput = el('input', {
          type: 'number',
          step: 'any',
          min: '0',
          max: String(selectedPos.qty),
          placeholder: `Tối đa ${fmtQ(selectedPos.qty)}`,
          value: state.customQty,
          oninput: (ev) => { state.customQty = ev.target.value; state.error = ''; updatePreviewOnly(); },
        });
        const inputsRow = el('div', { class: 'nexo-pc-row' }, [
          el('label', { class: 'nexo-pc-field' }, [el('span', { text: 'Khối lượng tùy chỉnh' }), qtyInput]),
        ]);
        if (state.orderType === 'limit') {
          inputsRow.append(
            el('label', { class: 'nexo-pc-field' }, [
              el('span', { text: 'Giá Limit đóng' }),
              el('input', {
                type: 'number',
                step: 'any',
                min: '0',
                value: state.limitPrice,
                placeholder: 'Nhập giá Limit',
                oninput: (ev) => { state.limitPrice = ev.target.value; state.error = ''; updatePreviewOnly(); },
              }),
            ])
          );
        }
        modal.append(inputsRow);

        const previewBox = el('div', { class: 'nexo-pc-preview', id: 'nexoPcPreview' });
        modal.append(previewBox);
        const errBox = el('div', { class: 'nexo-pc-err', id: 'nexoPcErr', hidden: !state.error, text: state.error });
        modal.append(errBox);

        const confirmBtn = el('button', {
          type: 'button',
          class: state.orderType === 'limit' ? 'limit' : 'danger',
          id: 'nexoPcConfirm',
          text: state.orderType === 'limit' ? 'Đặt Limit đóng' : 'Xác nhận đóng',
          onclick: async () => {
            const qtyVal = state.customQty !== '' ? Number(state.customQty) : null;
            if (qtyVal !== null && (!Number.isFinite(qtyVal) || qtyVal <= 0)) {
              state.error = 'Khối lượng đóng phải lớn hơn 0.';
              render();
              return;
            }
            const limitVal = state.orderType === 'limit' ? Number(state.limitPrice) : null;
            if (state.orderType === 'limit' && (!Number.isFinite(limitVal) || limitVal <= 0)) {
              state.error = 'Giá Limit phải lớn hơn 0.';
              render();
              return;
            }
            const res = await bridge?.closePositionAdvanced?.({
              source: selectedPos.source,
              ratio: qtyVal === null ? state.ratio : undefined,
              qty: qtyVal !== null ? qtyVal : undefined,
              orderType: state.orderType,
              limitPrice: limitVal,
              closeId: makeCloseId(state.orderType === 'limit' ? 'lmt' : 'mkt'),
              reason: state.orderType === 'limit'
                ? `Đóng Limit Reduce-Only @ ${fmtP(limitVal)}`
                : `Đóng ${qtyVal !== null ? `KL ${fmtQ(Math.min(qtyVal, selectedPos.qty))}` : `${Math.round(state.ratio * 100)}%`} Market (Reduce-Only)`,
            });
            if (!res?.ok) {
              state.error = res?.message || 'Không thể thực hiện lệnh đóng.';
              render();
              return;
            }
            closeModal();
          },
        });

        modal.append(
          el('div', { class: 'nexo-pc-foot' }, [
            el('button', { type: 'button', text: 'Hủy', onclick: closeModal }),
            confirmBtn,
          ])
        );

        function updatePreviewOnly() {
          const refPx = state.orderType === 'limit' ? Number(state.limitPrice) : execPriceFor(selectedPos, quote);
          const pv = previewClose(selectedPos, refPx, state.customQty !== '' ? { qty: state.customQty } : { ratio: state.ratio });
          previewBox.replaceChildren();
          if (!pv) {
            previewBox.append(el('span', { text: 'Nhập khối lượng / giá hợp lệ để xem trước.' }), el('strong', { text: '—' }));
            confirmBtn.disabled = true;
            return;
          }
          confirmBtn.disabled = !bridge?.coords?.fresh && state.orderType === 'market';
          previewBox.append(
            el('span', { text: 'Giá dự kiến' }), el('strong', { text: fmtP(pv.execPrice) }),
            el('span', { text: 'Khối lượng đóng' }), el('strong', { text: `${fmtQ(pv.closeQty)} (${Math.round(pv.closeRatio * 100)}%)${pv.clamped ? ' · giới hạn' : ''}` }),
            el('span', { text: 'P/L ròng dự kiến' }), el('strong', { class: pv.netPnl >= 0 ? 'good' : 'bad', text: `${fmtU(pv.netPnl)} USDT (${pv.roe >= 0 ? '+' : ''}${pv.roe.toFixed(1)}%)` }),
            el('span', { text: 'Phí đóng dự kiến' }), el('strong', { text: `${fmtMoney(pv.fee)} USDT` }),
            el('span', { text: 'Ký quỹ giải phóng' }), el('strong', { text: `${fmtMoney(pv.releasedMargin)} USDT` }),
            el('span', { text: 'Khối lượng còn lại' }), el('strong', { text: pv.closedFull ? '0 (đóng hết)' : `${fmtQ(pv.remainingQty)} (${pv.remainingPct.toFixed(1)}%)` })
          );
          if (pv.clamped) {
            errBox.hidden = false;
            errBox.textContent = `Reduce-Only: tự giới hạn tối đa ${fmtQ(selectedPos.qty)} (không mở ngược chiều).`;
          } else if (state.error) {
            errBox.hidden = false;
            errBox.textContent = state.error;
          } else {
            errBox.hidden = true;
          }
        }
        updatePreviewOnly();
      }
    } else {
      // Group close tab
      const groups = [
        ['LONG', 'Đóng LONG'],
        ['SHORT', 'Đóng SHORT'],
        ['PROFIT', 'Đang lời'],
        ['LOSS', 'Đang lỗ'],
        ['ALL', 'Đóng tất cả'],
      ];
      modal.append(
        el('div', { class: 'nexo-pc-groups' }, groups.map(([g, label]) =>
          el('button', {
            type: 'button',
            class: state.group === g ? 'active' : '',
            text: label,
            onclick: () => { state.group = g; state.error = ''; render(); },
          })
        ))
      );
      const summary = previewGroupClose(positions, state.group, quote);
      modal.append(
        el('div', { class: 'nexo-pc-preview' }, [
          el('span', { text: 'Vị thế khớp nhóm' }), el('strong', { text: `${summary.count} / ${positions.length}` }),
          el('span', { text: 'P/L ròng dự kiến' }), el('strong', { class: summary.totalNetPnl >= 0 ? 'good' : 'bad', text: `${fmtU(summary.totalNetPnl)} USDT` }),
          el('span', { text: 'Tổng phí dự kiến' }), el('strong', { text: `${fmtMoney(summary.totalFee)} USDT` }),
          el('span', { text: 'Ký quỹ giải phóng' }), el('strong', { text: `${fmtMoney(summary.totalReleasedMargin)} USDT` }),
          el('span', { text: 'Còn lại sau đóng' }), el('strong', { text: `${Math.max(0, positions.length - summary.count)} vị thế` }),
        ])
      );
      if (state.error) modal.append(el('div', { class: 'nexo-pc-err', text: state.error }));
      modal.append(
        el('div', { class: 'nexo-pc-foot' }, [
          el('button', { type: 'button', text: 'Hủy', onclick: closeModal }),
          el('button', {
            type: 'button',
            class: 'danger',
            disabled: summary.count === 0 || !bridge?.coords?.fresh,
            text: `Đóng ${summary.count} vị thế`,
            onclick: async () => {
              const res = await bridge?.batchClosePositions?.({
                group: state.group,
                closeId: makeCloseId('grp'),
                reason: `Đóng theo nhóm ${state.group} (Reduce-Only)`,
              });
              if (!res?.ok) {
                state.error = res?.message || 'Không thể đóng nhóm vị thế.';
                render();
                return;
              }
              closeModal();
            },
          }),
        ])
      );
    }

    if (pending.length) {
      modal.append(
        el('div', { class: 'nexo-pc-pending' }, [
          el('div', { class: 'nexo-pc-note', text: `Lệnh Limit đóng đang chờ (${pending.length}):` }),
          ...pending.map((o) =>
            el('div', { class: 'nexo-pc-pending-row' }, [
              el('span', { text: `${srcLabel(o.source)} ${o.side === 1 ? 'LONG' : 'SHORT'} · KL ${fmtQ(o.qty)} @ ${fmtP(o.limitPrice)}` }),
              el('button', {
                type: 'button',
                text: 'Hủy',
                onclick: async () => {
                  const r=await bridge?.cancelLimitClose?.(o.id);
                  if(!r?.ok)state.error=r?.message||'Không thể hủy lệnh.';
                  render();
                },
              }),
            ])
          ),
        ])
      );
    }

    modal.append(
      el('div', {
        class: 'nexo-pc-note',
        text: 'Reduce-Only: chống đóng trùng, tự cập nhật SL/TP & khối lượng bảo vệ khi đóng một phần. Đảo chiều & Hedging thuộc V5.9.3 (chưa kích hoạt).',
      })
    );

    backdrop.replaceChildren(modal);
  }

  window.NexoPositionClose = {
    previewClose,
    filterGroupPositions,
    previewGroupClose,
    shouldTriggerLimitClose,
    open: openModal,
    close: closeModal,
    isOpen: () => state.open,
    render,
  };
})();
