'use strict';

(function (root) {
  if (typeof document === 'undefined') return;

  const state = {
    open: false,
    tab: 'ceo',
    lang: 'vi',
    loading: false,
    overview: null,
    cms: null,
    founderResult: null,
    founderInput: 'symbol,side,pnl,fee,margin,leverage,holdminutes,mae,mfe\nBTCUSDT,LONG,12.5,0.6,50,5,45,-2.1,15.0\nETHUSDT,SHORT,-4.2,0.5,40,5,30,-5.0,1.2',
    simScenario: 'BASE',
    simResult: null,
    allocResult: null,
    error: null,
  };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null) continue;
        if (k === 'text') node.textContent = String(v);
        else if (k === 'class') node.className = String(v);
        else if (k === 'on' && typeof v === 'object') {
          for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    if (Array.isArray(children)) {
      for (const c of children) {
        if (c == null) continue;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function isUnlocked() {
    return document.body && document.body.getAttribute('data-nexo-auth') !== 'locked';
  }

  function detectLang() {
    return (document.documentElement.getAttribute('lang') || '').toLowerCase().startsWith('en') ? 'en' : 'vi';
  }

  function authHeaders() {
    const h = { 'x-requested-with': 'NEXOTradeAI', 'content-type': 'application/json' };
    const token = root.NexoCloudSync && typeof root.NexoCloudSync.getSessionToken === 'function'
      ? root.NexoCloudSync.getSessionToken()
      : null;
    if (token) h.authorization = 'Bearer ' + token;
    return h;
  }

  function injectStyles() {
    if (document.getElementById('nexoV10Style')) return;
    const style = el('style', { id: 'nexoV10Style' });
    style.textContent = [
      '.nv10-launcher{position:fixed;right:112px;bottom:14px;z-index:880;display:flex;align-items:center;gap:6px;background:rgba(17,24,39,.95);color:#f8fafc;border:1px solid rgba(251,191,36,.48);border-radius:999px;padding:7px 12px;font:600 12px/1 system-ui,-apple-system,sans-serif;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.38)}',
      '.nv10-launcher:hover{border-color:#fbbf24}',
      'body[data-nexo-auth="locked"] .nv10-launcher,body[data-nexo-auth="locked"] .nv10-drawer{display:none!important}',
      '.nv10-drawer{position:fixed;inset:0;z-index:950;background:rgba(5,10,18,.72);display:none;align-items:center;justify-content:center;padding:12px}',
      '.nv10-drawer.is-open{display:flex}',
      '.nv10-panel{width:min(1100px,100%);max-height:92vh;background:#0c1320;color:#e6eefb;border:1px solid rgba(251,191,36,.28);border-radius:14px;display:flex;flex-direction:column;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;box-shadow:0 24px 64px rgba(0,0,0,.6)}',
      '.nv10-hdr{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;background:#10192b;border-bottom:1px solid rgba(148,163,184,.18)}',
      '.nv10-tabs{display:flex;flex-wrap:wrap;gap:6px;padding:8px 14px;background:#0a101d;border-bottom:1px solid rgba(148,163,184,.14)}',
      '.nv10-btn{background:#162235;color:#cbd5e1;border:1px solid rgba(148,163,184,.24);border-radius:8px;padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer}',
      '.nv10-btn.active{background:#b45309;color:#fff;border-color:#fbbf24}',
      '.nv10-body{padding:14px;overflow-y:auto;overflow-x:hidden;flex:1;min-height:260px}',
      '.nv10-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-bottom:12px}',
      '.nv10-card{background:#111c2d;border:1px solid rgba(148,163,184,.18);border-radius:10px;padding:10px 12px}',
      '.nv10-k{font-size:10px;color:#94a3b8;text-transform:uppercase;letter-spacing:.35px}',
      '.nv10-v{font-size:15px;font-weight:700;margin-top:4px;word-break:break-word}',
      '.nv10-v.ok{color:#34d399}.nv10-v.warn{color:#fbbf24}.nv10-v.bad{color:#f87171}',
      '.nv10-list{display:flex;flex-direction:column;gap:7px}',
      '.nv10-row{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:9px 10px;background:#111c2d;border:1px solid rgba(148,163,184,.16);border-radius:8px;font-size:12px}',
      '.nv10-tag{display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:700;background:#1e293b;color:#cbd5e1;border:1px solid rgba(148,163,184,.25)}',
      '.nv10-tag.good{color:#34d399;border-color:rgba(52,211,153,.4)}.nv10-tag.bad{color:#f87171;border-color:rgba(248,113,113,.4)}.nv10-tag.warn{color:#fbbf24;border-color:rgba(251,191,36,.4)}',
      '.nv10-textarea{width:100%;min-height:92px;background:#0a101d;color:#e6eefb;border:1px solid rgba(148,163,184,.28);border-radius:8px;padding:8px;font:12px/1.4 monospace;margin-bottom:8px}',
      '.nv10-note{font-size:11px;color:#94a3b8;line-height:1.45;margin-top:6px}',
      '.nv10-controls{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}',
      '@media(max-width:640px){.nv10-launcher{right:102px;bottom:10px;padding:6px 9px;font-size:11px}.nv10-grid{grid-template-columns:1fr}}',
    ].join('\n');
    document.head.appendChild(style);
  }

  async function apiGet(action) {
    const res = await fetch('/api/bot?action=' + encodeURIComponent(action), {
      method: 'GET',
      credentials: 'same-origin',
      headers: authHeaders(),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.message || json.error || ('HTTP ' + res.status));
    return json;
  }

  async function apiPost(action, body) {
    const res = await fetch('/api/bot?action=' + encodeURIComponent(action), {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(),
      body: JSON.stringify(body || {}),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.message || json.error || ('HTTP ' + res.status));
    return json;
  }

  async function loadOverview() {
    state.loading = true;
    state.error = null;
    render();
    try {
      const [ov, cms] = await Promise.all([apiGet('v10-overview'), apiGet('v10-cms')]);
      state.overview = ov;
      state.cms = cms;
    } catch (e) {
      state.error = e.message || 'API unavailable';
    } finally {
      state.loading = false;
      render();
    }
  }

  function renderCeo(body) {
    const en = state.lang === 'en';
    const d = state.overview;
    if (!d) {
      body.appendChild(el('div', { class: 'nv10-note', text: state.loading ? (en ? 'Loading Command Center…' : 'Đang tải Command Center…') : (en ? 'Click Refresh to load V10.0 overview.' : 'Nhấn Làm mới để tải tổng quan V10.0.') }));
      return;
    }
    const f = d.safetyFlags || {};
    body.appendChild(el('div', { class: 'nv10-grid' }, [
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Version' }), el('div', { class: 'nv10-v ok', text: 'V' + (d.version || '10.0.0') })]),
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'Live Trading' : 'Giao dịch thật' }), el('div', { class: 'nv10-v bad', text: f.LIVE_TRADING_ENABLED ? 'ON' : 'LOCKED' })]),
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'Commercial Mode' : 'Thương mại' }), el('div', { class: 'nv10-v warn', text: f.COMMERCIAL_ENABLED ? 'ON' : 'LOCKED' })]),
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'Auto Capital Transfer' : 'Chuyển vốn tự động' }), el('div', { class: 'nv10-v bad', text: f.AUTO_CAPITAL_TRANSFER_ENABLED ? 'ON' : 'LOCKED' })]),
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'Daily Target (Research)' : 'Mục tiêu nghiên cứu/ngày' }), el('div', { class: 'nv10-v ok', text: (f.DAILY_NET_PROFIT_TARGET_PERCENT ?? 5) + '%+ (No Cap)' })]),
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'RBAC Roles' : 'Phân quyền RBAC' }), el('div', { class: 'nv10-v', text: (d.roles?.length ?? 9) + ' roles' })]),
    ]));
    body.appendChild(el('div', { class: 'nv10-k', text: en ? '8 Core Pillars (144 Modules Consolidated)' : '8 Trụ cột cốt lõi (Hợp nhất 144 module)' }));
    const list = el('div', { class: 'nv10-list' });
    for (const p of d.pillars || []) {
      list.appendChild(el('div', { class: 'nv10-row' }, [
        el('div', {}, [el('strong', { text: p.index + '. ' + p.name }), el('div', { class: 'nv10-note', text: 'Modules: ' + p.modules + ' · Priority ' + p.priority })]),
        el('span', { class: 'nv10-tag ' + (p.status.startsWith('IMPLEMENTED') ? 'good' : 'warn'), text: p.status }),
      ]));
    }
    body.appendChild(list);
  }

  function renderShield(body) {
    const en = state.lang === 'en';
    const cs = state.overview?.capitalShield;
    if (!cs) return;
    const dt = cs.dailyTarget || {};
    const check = cs.sevenLayerCheck || {};
    body.appendChild(el('div', { class: 'nv10-grid' }, [
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'Defensive Mode' : 'Chế độ phòng thủ' }), el('div', { class: 'nv10-v warn', text: check.defensiveMode || 'NORMAL' })]),
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'Daily Return vs 5%+' : 'Lợi nhuận ngày vs 5%+' }), el('div', { class: 'nv10-v', text: (dt.dailyRealizedReturnPct ?? 0) + '% / ' + (dt.targetPct ?? 5) + '%+' })]),
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'Martingale' : 'Gấp thếp Martingale' }), el('div', { class: 'nv10-v bad', text: 'DISABLED' })]),
      el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: en ? 'Override Allowed' : 'Cho phép ghi đè' }), el('div', { class: 'nv10-v bad', text: 'NO' })]),
    ]));
    const list = el('div', { class: 'nv10-list' });
    for (const g of check.gates || []) {
      list.appendChild(el('div', { class: 'nv10-row' }, [
        el('div', {}, [el('strong', { text: 'Layer ' + g.layer + ': ' + g.name }), el('div', { class: 'nv10-note', text: g.issues.length ? g.issues.join(', ') : (en ? 'Passed' : 'Đạt') })]),
        el('span', { class: 'nv10-tag ' + (g.passed ? 'good' : 'bad'), text: g.passed ? 'PASS' : 'BLOCK' }),
      ]));
    }
    body.appendChild(list);
    body.appendChild(el('div', { class: 'nv10-note', text: dt.disclaimer || '' }));
  }

  function renderFounderLab(body) {
    const en = state.lang === 'en';
    const ta = el('textarea', { class: 'nv10-textarea', value: state.founderInput });
    ta.value = state.founderInput;
    ta.addEventListener('input', () => { state.founderInput = ta.value; });
    const btn = el('button', {
      class: 'nv10-btn active',
      text: en ? 'Analyze Trade History (Research)' : 'Phân tích lịch sử giao dịch',
      on: {
        click: async () => {
          try {
            state.founderResult = await apiPost('v10-founder-lab', { csv: state.founderInput, referenceCapital: 100 });
            state.error = null;
          } catch (e) { state.error = e.message; }
          render();
        },
      },
    });
    body.appendChild(el('div', { class: 'nv10-note', text: en ? 'Paste Bitget CSV or JSON trade history (no secrets). Distinguished Account ROI vs Margin ROE.' : 'Dán CSV hoặc JSON lịch sử Bitget (không dán API key). Phân biệt ROI tài khoản và ROE ký quỹ.' }));
    body.appendChild(ta);
    body.appendChild(el('div', { class: 'nv10-controls' }, [btn]));
    const r = state.founderResult;
    if (r && r.ok) {
      body.appendChild(el('div', { class: 'nv10-grid' }, [
        el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Trades' }), el('div', { class: 'nv10-v', text: r.tradeCount + ' (L:' + r.longCount + ' / S:' + r.shortCount + ')' })]),
        el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Net PnL' }), el('div', { class: 'nv10-v ' + (r.netPnl >= 0 ? 'ok' : 'bad'), text: r.netPnl + ' USDT' })]),
        el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Account ROI / Margin ROE' }), el('div', { class: 'nv10-v', text: r.accountRoiPct + '% / ' + (r.avgMarginRoePct ?? '—') + '%' })]),
        el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Status' }), el('div', { class: 'nv10-v warn', text: 'HYPOTHESIS ONLY' })]),
      ]));
      body.appendChild(el('div', { class: 'nv10-note', text: en ? r.noteEn : r.noteVi }));
    }
  }

  function renderTreasury(body) {
    const en = state.lang === 'en';
    const t = state.overview?.treasury;
    if (!t) return;
    body.appendChild(el('div', { class: 'nv10-note', text: en ? 'Segregated Corporate Treasury — strictly isolated from customer funds. Default Fixed Capital; zero auto-transfers.' : 'Ngân quỹ doanh nghiệp tách biệt hoàn toàn khỏi tiền thành viên. Mặc định Fixed Capital, không tự chuyển tiền.' }));
    const list = el('div', { class: 'nv10-list' });
    for (const f of t.funds || []) {
      list.appendChild(el('div', { class: 'nv10-row' }, [
        el('strong', { text: f.id }),
        el('span', { class: 'nv10-tag', text: (en ? 'Available: ' : 'Khả dụng: ') + f.availableBalance + ' · ' + (en ? 'Reserved: ' : 'Dự phòng: ') + f.reservedBalance }),
      ]));
    }
    body.appendChild(list);
    const simAllocBtn = el('button', {
      class: 'nv10-btn active',
      text: en ? 'Test 40/30/30 Allocation Proposal' : 'Kiểm tra đề xuất phân bổ 40/30/30',
      on: {
        click: async () => {
          try {
            state.allocResult = await apiPost('v10-allocation-propose', {
              netVerifiedCashFlow: 1000, taxDue: 100, operatingDue: 200, refundReserveDue: 100,
              emergencyReserveBalance: 500, minEmergencyReserve: 300,
              ratios: { proprietaryTradingPct: 40, corporateReservePct: 30, businessGrowthPct: 30 },
            });
            state.error = null;
          } catch (e) { state.error = e.message; }
          render();
        },
      },
    });
    body.appendChild(el('div', { class: 'nv10-controls' }, [simAllocBtn]));
    if (state.allocResult) {
      body.appendChild(el('div', { class: 'nv10-row' }, [
        el('span', { text: 'Status: ' + state.allocResult.status + ' · Distributable: ' + state.allocResult.distributableCash }),
        el('span', { class: 'nv10-tag warn', text: 'Reinvest Flag: LOCKED · AutoExec: false' }),
      ]));
    }
  }

  function renderSimulator(body) {
    const en = state.lang === 'en';
    const btns = ['ADVERSE', 'BASE', 'FAVORABLE'].map((sc) =>
      el('button', {
        class: 'nv10-btn' + (state.simScenario === sc ? ' active' : ''),
        text: sc,
        on: {
          click: async () => {
            state.simScenario = sc;
            try {
              const res = await apiPost('v10-simulate', { initialCapital: 1000, months: 12, monthlySubRevenue: 0, monthlyExpenses: 0, reinvestPct: 40, scenario: sc });
              state.simResult = res.simulation;
              state.error = null;
            } catch (e) { state.error = e.message; }
            render();
          },
        },
      })
    );
    body.appendChild(el('div', { class: 'nv10-controls' }, btns));
    const s = state.simResult;
    if (s) {
      body.appendChild(el('div', { class: 'nv10-grid' }, [
        el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Scenario' }), el('div', { class: 'nv10-v', text: s.scenario })]),
        el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Ending Trading Capital' }), el('div', { class: 'nv10-v', text: s.endingTradingCapital + ' USD' })]),
        el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Ending Reserve' }), el('div', { class: 'nv10-v', text: s.endingCorporateReserve + ' USD' })]),
        el('div', { class: 'nv10-card' }, [el('div', { class: 'nv10-k', text: 'Guaranteed?' }), el('div', { class: 'nv10-v bad', text: 'NO (SIMULATION)' })]),
      ]));
      body.appendChild(el('div', { class: 'nv10-note', text: s.disclaimer }));
    } else {
      body.appendChild(el('div', { class: 'nv10-note', text: en ? 'Select a scenario (ADVERSE / BASE / FAVORABLE) to simulate 12 months.' : 'Chọn kịch bản (ADVERSE / BASE / FAVORABLE) để mô phỏng 12 tháng.' }));
    }
  }

  function renderCms(body) {
    const en = state.lang === 'en';
    const pages = state.cms?.pages || [];
    const list = el('div', { class: 'nv10-list' });
    for (const p of pages) {
      list.appendChild(el('div', { class: 'nv10-row' }, [
        el('div', {}, [el('strong', { text: (en ? p.titleEn : p.titleVi) + ' (' + p.slug + ')' }), el('div', { class: 'nv10-note', text: 'Blocks: ' + p.blocks.join(', ') + ' · v' + p.version })]),
        el('span', { class: 'nv10-tag ' + (p.status === 'PUBLISHED' ? 'good' : 'warn'), text: p.status }),
      ]));
    }
    body.appendChild(list);
    body.appendChild(el('div', { class: 'nv10-note', text: en ? 'Zero fake testimonials or unverified profit claims allowed in CMS.' : 'Cấm đánh giá giả và số liệu lợi nhuận chưa xác minh trong CMS.' }));
  }

  function renderEmergency(body) {
    const en = state.lang === 'en';
    const ctrls = state.overview?.emergencyControls || {};
    const list = el('div', { class: 'nv10-list' });
    for (const [k, val] of Object.entries(ctrls)) {
      list.appendChild(el('div', { class: 'nv10-row' }, [
        el('div', {}, [el('strong', { text: k }), el('div', { class: 'nv10-note', text: en ? 'Independent switch — stopping new entries never auto-closes member positions.' : 'Công tắc độc lập — ngừng mở lệnh mới không tự động đóng vị thế.' })]),
        el('span', { class: 'nv10-tag ' + (val ? 'bad' : 'good'), text: val ? 'ACTIVE / LOCKED' : 'STANDBY' }),
      ]));
    }
    body.appendChild(list);
  }

  function render() {
    let drawer = document.getElementById('nexoV10Drawer');
    if (!drawer) {
      drawer = el('div', { id: 'nexoV10Drawer', class: 'nv10-drawer', on: { click: (e) => { if (e.target === drawer) { state.open = false; render(); } } } });
      document.body.appendChild(drawer);
    }
    drawer.classList.toggle('is-open', state.open && isUnlocked());
    if (!state.open) return;

    state.lang = detectLang();
    const en = state.lang === 'en';
    clear(drawer);

    const tabs = [
      { id: 'ceo', vi: 'CEO & 8 Trụ cột', en: 'CEO & Pillars' },
      { id: 'shield', vi: 'Capital Shield 360°', en: 'Capital Shield 360°' },
      { id: 'founder', vi: 'Founder Lab', en: 'Founder Lab' },
      { id: 'treasury', vi: 'Treasury & Flywheel', en: 'Treasury & Flywheel' },
      { id: 'sim', vi: 'Mô phỏng', en: 'Simulator' },
      { id: 'cms', vi: 'CMS', en: 'CMS' },
      { id: 'emergency', vi: 'Khẩn cấp & Cờ', en: 'Emergency & Flags' },
    ];

    const body = el('div', { class: 'nv10-body' });
    if (state.error) body.appendChild(el('div', { class: 'nv10-row' }, [el('span', { class: 'nv10-tag bad', text: state.error })]));
    if (state.tab === 'ceo') renderCeo(body);
    else if (state.tab === 'shield') renderShield(body);
    else if (state.tab === 'founder') renderFounderLab(body);
    else if (state.tab === 'treasury') renderTreasury(body);
    else if (state.tab === 'sim') renderSimulator(body);
    else if (state.tab === 'cms') renderCms(body);
    else renderEmergency(body);

    drawer.appendChild(el('div', { class: 'nv10-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'NEXO V10.0 Command Center' }, [
      el('div', { class: 'nv10-hdr' }, [
        el('div', {}, [
          el('strong', { text: 'NEXO COMMAND CENTER · V10.0+' }),
          el('div', { class: 'nv10-note', text: en ? 'Research. Adapt. Trade. Protect. Earn. Reinvest. Scale. · LIVE=false' : 'Nghiên cứu. Thích nghi. Giao dịch. Bảo vệ. Doanh thu. Tái đầu tư. Mở rộng. · LIVE=false' }),
        ]),
        el('div', { class: 'nv10-controls' }, [
          el('button', { class: 'nv10-btn', text: en ? 'Refresh' : 'Làm mới', on: { click: loadOverview } }),
          el('button', { class: 'nv10-btn', text: '✕', 'aria-label': 'Close', on: { click: () => { state.open = false; render(); } } }),
        ]),
      ]),
      el('div', { class: 'nv10-tabs' }, tabs.map((t) =>
        el('button', { class: 'nv10-btn' + (state.tab === t.id ? ' active' : ''), text: en ? t.en : t.vi, on: { click: () => { state.tab = t.id; render(); } } })
      )),
      body,
    ]));
  }

  function mountLauncher() {
    injectStyles();
    if (document.getElementById('nexoV10Launcher')) return;
    document.body.appendChild(el('button', {
      id: 'nexoV10Launcher',
      class: 'nv10-launcher',
      type: 'button',
      'aria-label': 'Open NEXO V10.0 Command Center',
      on: { click: () => { state.open = true; render(); if (!state.overview) loadOverview(); } },
    }, [el('span', { text: 'V10 Command' })]));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountLauncher);
  else mountLauncher();

  root.NexoV10CommandCenter = {
    open: () => { state.open = true; render(); if (!state.overview) loadOverview(); },
    close: () => { state.open = false; render(); },
    getState: () => ({ open: state.open, tab: state.tab }),
  };
})(typeof window === 'undefined' ? globalThis : window);
