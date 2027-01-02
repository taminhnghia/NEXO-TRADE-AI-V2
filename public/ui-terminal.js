'use strict';
(() => {
  // NEXO Trade AI V10.0.0 — Terminal UI Shell (Auth Gate, Emergency Stop, Bitget Demo Diagnostics, Risk Recovery, Strategy Lab, VI/EN, Theme, Daily Report).
  // Zero innerHTML. LIVE_TRADING_ENABLED = false.

  const LANG_KEY = 'nexo-lang-v1';
  const THEME_KEY = 'nexo-theme-v1';
  const CSRF_HEADER = { 'X-Requested-With': 'NEXOTradeAI' };

  const I18N = {
    vi: {
      pill: 'MÔ PHỎNG · TIỀN ẢO',
      bell: 'Thông báo',
      emergency: 'Dừng khẩn cấp',
      runBot: 'Chạy Bot',
      stopBot: 'Dừng Bot',
      closeAll: 'Đóng tất cả',
      longBtn: 'LONG ảo',
      shortBtn: 'SHORT ảo',
      tradeTitle: 'Giao dịch ảo',
      posTitle: 'Vị thế ảo',
      labNav: 'Strategy Lab',
      labTitle: 'Strategy Lab · Nghiên cứu 6 chiến lược',
      labRun: 'Chạy mô phỏng nến đã tải',
      labNote: 'Đánh giá song song 6 chiến lược trên nến đã đóng (không look-ahead, đã tính phí & trượt giá). ORDER_FLOW chỉ kích hoạt khi có dữ liệu sổ lệnh/khớp lệnh thật. Smart Hedging: OFF mặc định.',
      authNeedLogin: 'Bắt buộc đăng nhập để giao dịch & điều khiển BOT.',
      authExpired: 'Phiên xác thực quá 48h — chỉ cho phép quản lý đóng lệnh & Emergency Stop.',
      authBtn: 'Đăng nhập / Cloud',
      acctTitle: 'Tách biệt tài khoản · Paper / Bitget Demo / Live',
      paperLabel: 'Sổ mô phỏng Cloud',
      demoLabel: 'BITGET DEMO (Sàn thử nghiệm)',
      liveLabel: 'LIVE (Khóa cứng)',
      btnDiag: 'Kiểm tra kết nối Demo',
      btnReconcile: 'Xem trước đối soát',
      btnRisk: 'Chẩn đoán khóa rủi ro & BOT',
      btnDemoTest: 'Thử lệnh Demo tối thiểu',
      demoTestConfirmLabel: 'Nhập DEMO_TEST_ORDER để xác nhận mở và đóng reduce-only khối lượng tối thiểu trên Bitget Demo:',
      demoTestRun: 'Xác nhận chạy test Demo',
      demoTestCancel: 'Hủy',
      demoTestDisabledPaper: 'Chỉ khả dụng khi server đặt EXECUTION_MODE=bitget-demo và đăng nhập <48h.',
      noAuthDiag: 'Hãy đăng nhập để chạy kiểm tra kết nối, đối soát và chẩn đoán khóa rủi ro.',
      initialCap: 'Vốn ban đầu',
      cloudBal: 'Số dư Cloud',
      demoEquity: 'Equity Demo',
      demoAvail: 'Khả dụng Demo',
      notConnected: 'Chưa xác thực sàn',
      nav: {
        futures: 'Giao dịch',
        strategyLabPage: 'Strategy Lab',
        fibPage: 'Fibonacci đa khung',
        technicalPage: 'Phân tích kỹ thuật',
        strategyGuide: 'Bảo vệ & thống kê BOT',
        botSettingsPage: 'Cài đặt BOT',
        marketQuotesPage: 'Giá & sổ giá',
        realAccount: 'Tài khoản',
        liveJournal: 'Nhật ký',
        backtest: 'Kiểm định',
        edgePage: 'Nghiên cứu Edge',
        whitepaper: 'Whitepaper',
      },
      themeDark: 'Tối',
      themeLight: 'Sáng',
    },
    en: {
      pill: 'PAPER · SIMULATED',
      bell: 'Alerts',
      emergency: 'Emergency Stop',
      runBot: 'Start Bot',
      stopBot: 'Stop Bot',
      closeAll: 'Close All',
      longBtn: 'Paper LONG',
      shortBtn: 'Paper SHORT',
      tradeTitle: 'Paper Trading',
      posTitle: 'Open Positions',
      labNav: 'Strategy Lab',
      labTitle: 'Strategy Lab · 6-Strategy Research Engine',
      labRun: 'Run on Loaded Candles',
      labNote: 'Parallel evaluation of 6 strategies on strictly closed candles (no look-ahead, includes fees & slippage). ORDER_FLOW requires live order book/fills. Smart Hedging: OFF by default.',
      authNeedLogin: 'Authentication required before trading or starting the BOT.',
      authExpired: '48h re-auth expired — protective closes & Emergency Stop remain enabled.',
      authBtn: 'Sign In / Cloud',
      acctTitle: 'Account Separation · Paper / Bitget Demo / Live',
      paperLabel: 'Cloud simulation ledger',
      demoLabel: 'BITGET DEMO (Exchange Sandbox)',
      liveLabel: 'LIVE (Hard Locked)',
      btnDiag: 'Check Demo Connectivity',
      btnReconcile: 'Reconciliation Preview',
      btnRisk: 'Risk Lock & BOT Diagnostics',
      btnDemoTest: 'Min-Size Demo Test',
      demoTestConfirmLabel: 'Type DEMO_TEST_ORDER to confirm opening and reduce-only closing the minimum size on Bitget Demo:',
      demoTestRun: 'Confirm Demo Test',
      demoTestCancel: 'Cancel',
      demoTestDisabledPaper: 'Only available when EXECUTION_MODE=bitget-demo and login is verified within 48h.',
      noAuthDiag: 'Sign in to run connectivity diagnostics, reconciliation preview, and risk lock diagnosis.',
      initialCap: 'Initial Capital',
      cloudBal: 'Cloud Balance',
      demoEquity: 'Demo Equity',
      demoAvail: 'Demo Available',
      notConnected: 'Not exchange-authenticated',
      nav: {
        futures: 'Terminal',
        strategyLabPage: 'Strategy Lab',
        fibPage: 'Multi-TF Fib',
        technicalPage: 'Technicals',
        strategyGuide: 'BOT Guardian',
        botSettingsPage: 'BOT Settings',
        marketQuotesPage: 'Quotes & Book',
        realAccount: 'Account',
        liveJournal: 'Journal',
        backtest: 'Backtest',
        edgePage: 'Edge Lab',
        whitepaper: 'Whitepaper',
      },
      themeDark: 'Dark',
      themeLight: 'Light',
    },
  };

  let lang = 'vi';
  let theme = 'dark';
  let authState = { checked: false, authenticated: false, authExpired48h: false };
  let exchangeInfo = { mode: 'paper', configured: true, apiVersion: 'paper', accountType: 'PAPER', connected: false, paperOnly: true, liveTradingEnabled: false };
  let lastDiag = null;
  let demoOverview = null;
  let modeInfo = null;
  let modeMessage = '';
  let demoOverviewAt = 0;
  let overviewPending = null;
  const OVERVIEW_MAX_AGE = 120_000;
  let exchangeChecked = false;
  let lastRecon = null;
  let lastRisk = null;
  let lastDemoTest = null;
  let demoTestOpen = false;
  let demoTestConfirmText = '';
  let demoPanelBusy = false;

  try {
    const savedLang = localStorage.getItem(LANG_KEY);
    if (savedLang === 'en' || savedLang === 'vi') lang = savedLang;
    const savedTheme = localStorage.getItem(THEME_KEY);
    if (savedTheme === 'light' || savedTheme === 'dark') theme = savedTheme;
  } catch {}

  function t(key) {
    return I18N[lang]?.[key] ?? I18N.vi[key] ?? key;
  }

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
    if (document.getElementById('nexoV6Styles')) return;
    const st = el('style', { id: 'nexoV6Styles' });
    st.textContent = `
.nexo-hdr-ctrl{display:inline-flex;align-items:center;gap:5px}
.nexo-mini-toggle{background:#182b39;border:1px solid #385264;color:#d5e8f2;border-radius:6px;padding:5px 8px;font-size:12px;font-weight:700;cursor:pointer;min-height:30px}
.nexo-mini-toggle:hover{border-color:#6be0c6;color:#8df2e0}
.nexo-emergency-btn{background:#5d1826!important;border-color:#e14865!important;color:#ffe4e9!important;font-weight:800!important;letter-spacing:.2px}
.nexo-emergency-btn:hover{background:#7c1f31!important}
.nexo-auth-gate{margin:6px 0;padding:8px 9px;border:1px solid #8a6c2d;background:#2f2514;color:#f5dfa8;border-radius:8px;font-size:11.5px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:space-between}
.nexo-auth-gate.ok{display:none}
.nexo-auth-gate button{background:#70e3cf;color:#0e2521;border:0;border-radius:5px;padding:4px 9px;font-size:11.5px;font-weight:700;cursor:pointer}
.nexo-lab-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin:10px 0}
.nexo-lab-card{border:1px solid #2e4252;background:#101c28;border-radius:9px;padding:10px;font-size:12.5px}
.nexo-lab-card strong{display:block;font-size:13px;color:#8df2e0;margin-bottom:4px}
.nexo-mode-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0;padding:8px 10px;border:1px solid #2e4656;background:#0e1b27;border-radius:8px;font-size:12px;color:#c9dde9}
.nexo-mode-pill{padding:2px 7px;border-radius:4px;font-weight:700;font-size:11px;background:#173e3a;color:#8df2e0;border:1px solid #3c8f81}
.nexo-mode-pill.demo{background:#18324c;color:#93d1ff;border-color:#3a79b0}
.nexo-mode-pill.lock{background:#3a1d26;color:#ffb4c0;border-color:#9e465a}
.nexo-acct-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin:10px 0}
.nexo-acct-card{border:1px solid #2d4454;background:#0e1b27;border-radius:9px;padding:10px;font-size:12px;display:flex;flex-direction:column;gap:5px}
.nexo-acct-card h3{margin:0;font-size:12.5px;display:flex;justify-content:space-between;align-items:center;gap:6px;color:#edf7fb}
.nexo-acct-kv{display:flex;justify-content:space-between;gap:8px;color:#adc3d2;font-variant-numeric:tabular-nums}
.nexo-acct-kv b{color:#edf7fb;text-align:right}
.nexo-acct-actions{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}
.nexo-diag-box{border:1px solid #2c4353;background:#0b151f;border-radius:8px;padding:9px 10px;margin-top:8px;font-size:12px;display:flex;flex-direction:column;gap:5px}
.nexo-diag-box.good{border-color:#3a8979;background:#0f2824}
.nexo-diag-box.bad{border-color:#8a3d4d;background:#29131a}
.nexo-confirm-box{border:1px solid #8a6c2d;background:#241c0e;border-radius:8px;padding:10px;margin-top:8px;display:flex;flex-direction:column;gap:7px;font-size:12px;color:#f5dfa8}
.nexo-confirm-box input{background:#09121b;border:1px solid #594a28;color:#edf7fb;border-radius:6px;padding:6px 8px;font-size:12.5px}

:root[data-theme="light"] body{background:#f2f5f9;color:#14202b}
:root[data-theme="light"] header{background:#ffffffee;border-bottom-color:#d4dde6}
:root[data-theme="light"] .panel,:root[data-theme="light"] .metric,:root[data-theme="light"] .orderChart,:root[data-theme="light"] .chartPane,:root[data-theme="light"] .manualTicket,:root[data-theme="light"] .nexo-lab-card,:root[data-theme="light"] .nexo-mode-bar{background:#ffffff;border-color:#cfd9e3;color:#172531}
:root[data-theme="light"] .pane-header,:root[data-theme="light"] .layout-toolbar{background:#edf2f7;border-color:#cfd9e3;color:#172531}
:root[data-theme="light"] .btn,:root[data-theme="light"] .nexo-mini-toggle,:root[data-theme="light"] .layout-toolbar button,:root[data-theme="light"] .layout-toolbar select,:root[data-theme="light"] .pane-header button,:root[data-theme="light"] #noticeBell,:root[data-theme="light"] #noticeDismiss,:root[data-theme="light"] #noticeRead{background:#eef3f8;border-color:#c1cedb;color:#1a2936}
:root[data-theme="light"] .nav button{color:#3c5163}
:root[data-theme="light"] .nav button.active{background:#d7f2ec;color:#0e574c}
:root[data-theme="light"] p,:root[data-theme="light"] .metric label,:root[data-theme="light"] .muted,:root[data-theme="light"] .foot{color:#4d6173}
:root[data-theme="light"] .field input,:root[data-theme="light"] .field select{background:#f7fafd;border-color:#bcc9d6;color:#14202b}
:root[data-theme="light"] #noticePanel{background:#ffffff;border-color:#c5d1dc;color:#14202b}
:root[data-theme="light"] #noticePanel .notice-controls{background:#ffffff}
:root[data-theme="light"] th,:root[data-theme="light"] td{border-bottom-color:#dbe3eb;color:#192836}
:root[data-theme="light"] .nexo-auth-gate{background:#fff6e2;border-color:#d6b05c;color:#5c4310}
:root[data-theme="light"] .empty{border-color:#bcc9d6;color:#4e6375}
:root[data-theme="light"] .notice{background:#f8f3e6;color:#4f401a}
:root[data-theme="light"] .trendAlert{background:#e9eff5;color:#1f3344}
@media(max-width:650px){.nexo-mini-toggle{padding:3px 6px;font-size:10px;min-height:25px}}
    `;
    document.head.append(st);
  }

  function applyTheme(next) {
    theme = next === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(THEME_KEY, theme); } catch {}
    const btn = document.getElementById('themeToggle');
    if (btn) btn.textContent = theme === 'light' ? t('themeDark') : t('themeLight');
  }

  function applyLang(next) {
    lang = next === 'en' ? 'en' : 'vi';
    document.documentElement.lang = lang;
    try { localStorage.setItem(LANG_KEY, lang); } catch {}
    const btn = document.getElementById('langToggle');
    if (btn) btn.textContent = lang === 'vi' ? 'EN' : 'VI';

    const pill = document.querySelector('.header-actions .pill');
    if (pill) pill.textContent = t('pill');
    const em = document.getElementById('emergencyStopBtn');
    if (em) em.textContent = t('emergency');
    const st = document.getElementById('fStart');
    if (st) st.textContent = t('runBot');
    const sp = document.getElementById('fStop');
    if (sp) sp.textContent = t('stopBot');
    const ca = document.getElementById('fCloseAll');
    if (ca) ca.textContent = t('closeAll');
    const lg = document.getElementById('fLong');
    if (lg) lg.textContent = t('longBtn');
    const sh = document.getElementById('fShort');
    if (sh) sh.textContent = t('shortBtn');
    const rTitle = document.querySelector('.tradeRail .railHeader h2');
    if (rTitle) rTitle.textContent = t('tradeTitle');
    const pTitle = document.getElementById('fPositionTitle');
    if (pTitle) pTitle.textContent = t('posTitle');
    const labTitle = document.getElementById('strategyLabTitle');
    if (labTitle) labTitle.textContent = t('labTitle');
    const labRun = document.getElementById('strategyLabRun');
    if (labRun) labRun.textContent = t('labRun');
    const labNote = document.getElementById('strategyLabNote');
    if (labNote) labNote.textContent = t('labNote');
    const navMap = I18N[lang].nav;
    for (const [tabId, label] of Object.entries(navMap)) {
      document.querySelectorAll(`.nav button[data-tab="${tabId}"]`).forEach((b) => {
        b.textContent = label;
      });
    }
    const themeBtn = document.getElementById('themeToggle');
    if (themeBtn) themeBtn.textContent = theme === 'light' ? t('themeDark') : t('themeLight');
    renderAuthGate();
    renderExchangeStatus();
  }

  function openCloudAuth() {
    const cloudBtn = document.getElementById('cloudSyncBtn') || document.getElementById('cloudOpenBtn') || document.querySelector('[data-cloud-open]');
    if (cloudBtn) {
      cloudBtn.click();
      return;
    }
    window.NexoNotify?.push(t('authNeedLogin'), 'info');
  }

  function renderAuthGate() {
    const gate = document.getElementById('nexoAuthGate');
    if (!gate) return;
    const locked = !authState.authenticated || authState.authExpired48h;
    gate.classList.toggle('ok', !locked);
    gate.hidden = !locked;
    if (locked) {
      const msg = gate.querySelector('.nexo-auth-msg');
      const btn = gate.querySelector('button');
      if (msg) msg.textContent = authState.authenticated ? t('authExpired') : t('authNeedLogin');
      if (btn) btn.textContent = t('authBtn');
    }
    // Enforce auth gate on trading/BOT-start actions while keeping close/emergency accessible when authenticated.
    for (const id of ['fStart', 'fLong', 'fShort']) {
      const b = document.getElementById(id);
      if (!b) continue;
      if (locked) {
        b.dataset.nexoAuthLocked = '1';
        b.disabled = true;
      } else if (b.dataset.nexoAuthLocked === '1') {
        delete b.dataset.nexoAuthLocked;
      }
    }
  }

  function installAuthInterceptor() {
    // Capture-phase guard guarantees trading & BOT actions cannot bypass auth even if another script re-enables the button.
    const guarded = new Set(['fStart', 'fLong', 'fShort']);
    document.addEventListener(
      'click',
      (ev) => {
        const target = ev.target?.closest?.('button');
        if (!target || !guarded.has(target.id)) return;
        if (!authState.authenticated || authState.authExpired48h) {
          ev.preventDefault();
          ev.stopPropagation();
          window.NexoNotify?.push(authState.authenticated ? t('authExpired') : t('authNeedLogin'), 'bad');
          openCloudAuth();
        }
      },
      true
    );
  }

  // Read-only preflight: never treat the Neon balance as funds on Bitget.
  function getEntryBlock(symbol) {
    const en = lang === 'en';
    if (!exchangeChecked) return en ? 'Checking execution mode.' : 'Đang xác minh chế độ giao dịch.';
    if (modeInfo?.supported && !modeInfo.initialized && exchangeInfo.mode === 'bitget-demo') return en ? 'Choose a simulation profile in Account before trading.' : 'Chọn hồ sơ mô phỏng trong Tài khoản trước khi giao dịch.';
    if (exchangeInfo.mode !== 'bitget-demo') return exchangeInfo.mode === 'paper' ? '' : (en ? 'Execution mode unavailable.' : 'Chế độ giao dịch không khả dụng.');
    if (!demoOverview || Date.now() - demoOverviewAt > OVERVIEW_MAX_AGE || !demoOverview.authenticated || demoOverview.activeMode !== 'bitget-demo') {
      return en ? 'Demo verification required. Refresh the account check.' : 'Cần xác minh Bitget Demo. Hãy kiểm tra lại tài khoản.';
    }
    const item = demoOverview.symbols?.find(x => x.symbol === symbol);
    if (item?.status !== 'supported') {
      return item?.status === 'unsupported' || item?.status === 'not_trading'
        ? (en ? `Bitget Demo does not support ${symbol} for trading.` : `Bitget Demo không hỗ trợ giao dịch ${symbol}.`)
        : (en ? `Demo contract ${symbol} is not verified.` : `Chưa xác minh hợp đồng Demo ${symbol}.`);
    }
    if (demoOverview.balanceStatus !== 'available' || !Number.isFinite(Number(demoOverview.balance?.available)) || Number(demoOverview.balance?.available) <= 0) {
      return en ? 'No verified available Demo USDT. Cloud balance cannot fund Demo orders.' : 'Chưa có USDT Demo khả dụng được xác minh. Số dư Cloud không dùng để đặt lệnh Bitget Demo.';
    }
    return '';
  }

  async function fetchDemoOverview(force = false) {
    if (!authState.authenticated) return;
    if (overviewPending) return overviewPending;
    if (!force && demoOverviewAt && Date.now() - demoOverviewAt < 60_000) return;
    const sessionId = authState.sessionId;
    const promise = (async () => {
      const r = await authedApi('/api/bot?action=demo-overview', { cache: 'no-store' }).catch(() => ({ok:false}));
      if (authState.authenticated && sessionId === authState.sessionId) {
        demoOverview = r.ok && r.data && typeof r.data === 'object' ? r.data : null;
        demoOverviewAt = Date.now();
        renderExchangeStatus();
        window.dispatchEvent(new Event('nexo-demo-preflight'));
      }
    })();
    overviewPending = promise;
    try { await promise; } finally { if (overviewPending === promise) overviewPending = null; }
  }

  async function refreshStatus() {
    try {
      const res = await fetch('/api/auth?action=status', { credentials: 'include', cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (authState.sessionId !== (data.sessionId || null)) { modeInfo = null; demoOverview = null; demoOverviewAt = 0; }
        authState = {
          checked: true,
          authenticated: Boolean(data.authenticated),
          authExpired48h: Boolean(data.authExpired48h),
          sessionId: data.sessionId || null,
        };
      }
    } catch {}
    try {
      const exRes = await fetch('/api/bot?action=exchange-status', { cache: 'no-store' });
      if (exRes.ok) {
        const exData = await exRes.json();
        if (exData?.exchange) { exchangeInfo = exData.exchange; exchangeChecked = true; }
      }
    } catch {}
    if (!authState.authenticated) { modeInfo = null; demoOverview = null; demoOverviewAt = 0; lastDiag = null; lastRecon = null; }
    renderAuthGate();
    renderExchangeStatus();
    window.dispatchEvent(new Event('nexo-demo-preflight'));
    if (authState.authenticated) {
      const r = await authedApi('/api/bot?action=mode-status', {cache:'no-store'}).catch(()=>({ok:false}));
      modeInfo = r.ok && r.data?.ok ? r.data : null;
      renderAccountDashboard();
    }
    if (authState.authenticated && exchangeInfo.mode === 'bitget-demo') await fetchDemoOverview();
  }

  async function authedApi(url, opts = {}) {
    if (window.NexoCloud && typeof window.NexoCloud.api === 'function') {
      return window.NexoCloud.api(url, opts);
    }
    try {
      const res = await fetch(url, {
        ...opts,
        credentials: 'same-origin',
        headers: {
          ...CSRF_HEADER,
          ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
          ...(opts.headers || {}),
        },
        body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
      });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, status: res.status, data };
    } catch {
      return { ok: false, status: 0, data: { error: 'NETWORK_ERROR', message: 'Network error' } };
    }
  }

  async function runAccountAction(kind) {
    if (demoPanelBusy) return;
    demoPanelBusy = true;
    renderAccountDashboard();
    try {
      if (kind === 'overview') {
        await fetchDemoOverview(true);
      } else if (kind === 'diag') {
        const r = await authedApi('/api/bot?action=bitget-diagnostics', { cache: 'no-store' });
        lastDiag = r.data && typeof r.data === 'object' ? { ...r.data, httpStatus: r.status } : { ok: false, error: 'INVALID_RESPONSE', httpStatus: r.status };
      } else if (kind === 'reconcile') {
        const r = await authedApi('/api/bot?action=reconcile', { method: 'POST', body: {} });
        lastRecon = r.data && typeof r.data === 'object' ? { ...r.data, httpStatus: r.status } : { ok: false, error: 'INVALID_RESPONSE', httpStatus: r.status };
      } else if (kind === 'risk') {
        const r = await authedApi('/api/bot?action=risk-diagnostics', { cache: 'no-store' });
        lastRisk = r.data && typeof r.data === 'object' ? { ...r.data, httpStatus: r.status } : { ok: false, error: 'INVALID_RESPONSE', httpStatus: r.status };
      } else if (kind === 'demo-test') {
        const r = await authedApi('/api/bot?action=demo-order-test', {
          method: 'POST',
          body: {
            confirm: true,
            expectedMode: exchangeInfo.mode,
            confirmText: demoTestConfirmText.trim(),
            clientOid: `dt_${Date.now().toString(36)}`,
          },
        });
        lastDemoTest = r.data && typeof r.data === 'object' ? { ...r.data, httpStatus: r.status } : { ok: false, error: 'INVALID_RESPONSE', httpStatus: r.status };
        if (r.ok) {
          demoTestOpen = false;
          demoTestConfirmText = '';
        }
      }
    } finally {
      demoPanelBusy = false;
      renderAccountDashboard();
    }
  }

  async function changeMode(targetMode) {
    if (demoPanelBusy || !modeInfo?.supported || !authState.authenticated || authState.authExpired48h) return;
    const revision = window.NexoCloud?.getPaperSummary?.()?.revision;
    const en = lang === 'en';
    if (!Number.isInteger(revision)) { modeMessage = en?'Cloud ledger not synchronized. Refresh Cloud.':'Sổ Cloud chưa đồng bộ. Hãy làm mới Cloud.'; renderAccountDashboard(); return; }
    if (!confirm(en ? 'Switch simulation profile? BOT must be stopped; risk protection stays locked.' : 'Chuyển hồ sơ mô phỏng? BOT phải dừng; khóa bảo vệ vốn được giữ nguyên.')) return;
    demoPanelBusy = true; modeMessage = ''; renderAccountDashboard();
    try {
      const r = await authedApi('/api/bot?action=mode-switch', {method:'POST',body:{targetMode,expectedRevision:revision,confirm:true}});
      if (r.ok && r.data?.ok) { location.reload(); return; }
      modeMessage = r.data?.message || (en?'Switch not confirmed. Refresh Cloud.':'Chưa xác nhận chuyển chế độ. Hãy đồng bộ lại.');
    } catch { modeMessage = en?'Connection error.':'Lỗi kết nối.'; }
    finally { demoPanelBusy = false; renderAccountDashboard(); }
  }

  function renderQuickModeControls() {
    const host = document.getElementById('nexoQuickMode');
    if (!host) return;
    const en = lang === 'en';
    const supported = modeInfo?.supported === true;
    if (!supported) {
      host.replaceChildren(el('span', { text: en ? 'Checking simulation profiles…' : 'Đang kiểm tra hồ sơ mô phỏng…' }));
      return;
    }
    const disabled = demoPanelBusy || !authState.authenticated || authState.authExpired48h;
    const active = modeInfo.initialized ? modeInfo.activeMode : null;
    host.replaceChildren(
      el('strong', {text:en?'Execution profile':'Hồ sơ giao dịch'}),
      el('div', {class:'nexo-acct-actions'}, [
        el('button', {class:`btn ${active==='paper'?'primary':''}`,type:'button',disabled:disabled||active==='paper',text:active==='paper'?'Paper ✓':'Paper',onclick:()=>changeMode('paper')}),
        el('button', {class:`btn ${active==='bitget-demo'?'primary':''}`,type:'button',disabled:disabled||active==='bitget-demo',text:active==='bitget-demo'?'Bitget Demo ✓':'Bitget Demo',onclick:()=>changeMode('bitget-demo')})
      ]),
      el('span',{text:active ? (en?'Simulated funds only; live orders disabled.':'Chỉ dùng tiền mô phỏng; giao dịch thật đã tắt.') : (en?'Choose Paper to keep the existing local ledger.':'Chọn Paper để dùng sổ mô phỏng hiện có.')}),
      ...(modeMessage ? [el('div',{class:'notice nexo-profile-switch-warning',role:'status'},[el('span',{text:(en?'Profile switch not completed: ':'Chưa chuyển hồ sơ: ')+modeMessage}),el('button',{class:'btn',type:'button','aria-label':en?'Dismiss profile switch message':'Ẩn thông báo chuyển hồ sơ',text:en?'Hide':'Ẩn',onclick:()=>{modeMessage='';renderAccountDashboard();}})])] : [])
    );
  }

  function renderAccountDashboard() {
    renderQuickModeControls();
    const panel = document.querySelector('#realAccount > .panel');
    if (!panel) return;
    let host = document.getElementById('nexoAccountHub');
    if (!host) {
      host = el('div', { id: 'nexoAccountHub' });
      panel.append(host);
    }
    const active = window.NexoCloud?.getPaperSummary?.() || null;
    const paper = modeInfo?.initialized && modeInfo.activeMode === 'bitget-demo' ? (modeInfo.profiles?.paper?.initialized ? modeInfo.profiles.paper : null) : active;
    const isDemoMode = exchangeInfo.mode === 'bitget-demo';
    const demoBal = demoOverview ? demoOverview.balance : (lastDiag?.mode === 'bitget-demo' ? lastDiag.checks?.balance?.data : null) || lastRecon?.exchangeBalance || null;
    const canDemoTest = isDemoMode && authState.authenticated && !authState.authExpired48h && !getEntryBlock('BTCUSDT');
    const pickMsg = (obj) => (lang === 'en' ? obj?.messageEn || obj?.messageVi || obj?.message : obj?.messageVi || obj?.messageEn || obj?.message) || '';

    const cards = el('div', { class: 'nexo-acct-grid' }, [
      el('div', { class: 'nexo-acct-card' }, [
        el('h3', {}, [el('span', { text: t('paperLabel') }), el('span', { class: 'nexo-mode-pill', text: exchangeChecked && exchangeInfo.mode === 'paper' ? (lang === 'en' ? 'ACTIVE' : 'ĐANG CHẠY') : 'PAPER' })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: t('initialCap') }), el('b', { text: paper ? `${paper.base.toFixed(2)} USDT` : '—' })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: t('cloudBal') }), el('b', { text: paper ? `${paper.cash.toFixed(2)} USDT` : '—' })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: lang === 'en' ? 'Risk Lock' : 'Khóa rủi ro' }), el('b', { text: paper ? (paper.locked ? 'LOCKED' : 'CLEAR') : '—' })]),
      ]),
      el('div', { class: 'nexo-acct-card' }, [
        el('h3', {}, [el('span', { text: t('demoLabel') }), el('span', { class: 'nexo-mode-pill demo', text: isDemoMode ? (lang === 'en' ? 'ACTIVE' : 'ĐANG CHẠY') : (lang === 'en' ? 'STANDBY' : 'CHỜ') })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: lang === 'en' ? 'API Flavor' : 'API' }), el('b', { text: String(lastDiag?.apiVersion || exchangeInfo.apiVersion || 'auto') })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: t('demoEquity') }), el('b', { text: demoBal ? `${Number(demoBal.equity || 0).toFixed(2)} USDT` : t('notConnected') })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: t('demoAvail') }), el('b', { text: demoBal ? `${Number(demoBal.available || 0).toFixed(2)} USDT` : '—' })]),
      ]),
      el('div', { class: 'nexo-acct-card' }, [
        el('h3', {}, [el('span', { text: t('liveLabel') }), el('span', { class: 'nexo-mode-pill lock', text: 'OFF' })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: 'LIVE_TRADING_ENABLED' }), el('b', { text: 'false' })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: lang === 'en' ? 'Withdraw / Transfer' : 'Rút / Chuyển quỹ' }), el('b', { text: 'FORBIDDEN' })]),
        el('div', { class: 'nexo-acct-kv' }, [el('span', { text: lang === 'en' ? 'Martingale' : 'Martingale' }), el('b', { text: 'OFF' })]),
      ]),
    ]);

    const actions = el('div', { class: 'nexo-acct-actions' }, [
      el('button', { class: 'btn primary', type: 'button', disabled: demoPanelBusy || !authState.authenticated, text: lang === 'en' ? 'Check Demo pairs & balance' : 'Kiểm tra cặp và số dư Demo', onclick: () => runAccountAction('overview') }),
      el('button', { class: 'btn', type: 'button', disabled: demoPanelBusy || !authState.authenticated, text: t('btnDiag'), onclick: () => runAccountAction('diag') }),
      el('button', { class: 'btn', type: 'button', disabled: demoPanelBusy || !authState.authenticated, text: t('btnReconcile'), onclick: () => runAccountAction('reconcile') }),
      el('button', { class: 'btn', type: 'button', disabled: demoPanelBusy || !authState.authenticated, text: t('btnRisk'), onclick: () => runAccountAction('risk') }),
      el('button', {
        class: 'btn',
        type: 'button',
        disabled: demoPanelBusy || !canDemoTest,
        title: canDemoTest ? '' : t('demoTestDisabledPaper'),
        text: t('btnDemoTest'),
        onclick: () => {
          demoTestOpen = !demoTestOpen;
          renderAccountDashboard();
        },
      }),
    ]);

    const children = [
      cards,
      !authState.authenticated ? el('div', { class: 'nexo-diag-box' }, [el('span', { text: t('noAuthDiag') })]) : null,
      actions,
    ];

    children.splice(1, 0, el('div', { class: 'nexo-diag-box' }, [
      el('strong', { text: (lang === 'en' ? 'Execution mode: ' : 'Chế độ thực thi: ') + (exchangeChecked ? (isDemoMode ? 'Bitget Demo' : 'Paper') : (lang === 'en' ? 'Checking' : 'Đang kiểm tra')) }),
      el('span', { text: modeInfo?.initialized ? (lang === 'en' ? 'Separate Cloud profiles; exchange funds are verified separately.' : 'Hai hồ sơ Cloud độc lập; số dư sàn được xác minh riêng.') : (lang === 'en' ? 'Legacy Cloud ledger preserved; switch requires verification.' : 'Giữ nguyên sổ Cloud cũ; chuyển chế độ cần xác minh.') }),
      ...(modeInfo?.supported ? [el('div', { class:'nexo-acct-actions' }, [
        el('button', {class:'btn',type:'button',disabled:demoPanelBusy||!authState.authenticated||authState.authExpired48h||modeInfo.busy||(modeInfo.initialized&&modeInfo.activeMode==='paper'),text:'Paper',onclick:()=>changeMode('paper')}),
        el('button', {class:'btn',type:'button',disabled:demoPanelBusy||!authState.authenticated||authState.authExpired48h||modeInfo.busy||(modeInfo.initialized&&modeInfo.activeMode==='bitget-demo'),text:'Bitget Demo',onclick:()=>changeMode('bitget-demo')})
      ])] : []),
      ...(modeMessage ? [el('span',{class:'bad',text:modeMessage})] : []),
    ]));
    if (demoOverview) {
      const labels = lang === 'en'
        ? {supported:'Supported',unsupported:'Unavailable',not_trading:'Not trading',unknown:'Not verified'}
        : {supported:'Được hỗ trợ',unsupported:'Không hỗ trợ',not_trading:'Không giao dịch',unknown:'Chưa xác minh'};
      children.push(el('div', { class: 'nexo-diag-box' }, [
        el('strong', { text: lang === 'en' ? 'Bitget Demo inventory (read-only)' : 'Danh sách hợp đồng Bitget Demo (chỉ đọc)' }),
        el('span', { text: demoOverview.authenticated ? (lang === 'en' ? 'Authenticated' : 'Đã xác thực') : (lang === 'en' ? 'Not verified' : 'Chưa xác minh kết nối') }),
        ...(demoOverview.balanceStatus === 'zero_or_unavailable' ? [el('span', { class: 'bad', text: lang === 'en' ? 'No available Demo USDT reported. Cloud funds are not exchange funds.' : 'API báo không có USDT Demo khả dụng. Vốn Cloud không phải vốn trên sàn.' })] : []),
        ...(demoOverview.symbols || []).map(item => el('div', { class: 'nexo-acct-kv' }, [el('span', { text: item.symbol }), el('b', {class: item.status === 'supported' ? 'good' : item.status === 'unsupported' ? 'bad' : '', text: labels[item.status] || labels.unknown })])),
      ]));
    }

    if (demoTestOpen && canDemoTest) {
      const inp = el('input', {
        type: 'text',
        autocomplete: 'off',
        placeholder: 'DEMO_TEST_ORDER',
      });
      inp.value = demoTestConfirmText;
      inp.addEventListener('input', () => { demoTestConfirmText = inp.value; });
      children.push(
        el('div', { class: 'nexo-confirm-box' }, [
          el('span', { text: t('demoTestConfirmLabel') }),
          inp,
          el('div', { class: 'nexo-acct-actions', style: 'margin:0' }, [
            el('button', { class: 'btn primary', type: 'button', disabled: demoPanelBusy, text: t('demoTestRun'), onclick: () => runAccountAction('demo-test') }),
            el('button', { class: 'btn', type: 'button', text: t('demoTestCancel'), onclick: () => { demoTestOpen = false; demoTestConfirmText = ''; renderAccountDashboard(); } }),
          ]),
        ])
      );
    }

    if (lastDiag) {
      children.push(
        el('div', { class: `nexo-diag-box ${lastDiag.connected ? 'good' : 'bad'}` }, [
          el('strong', { text: `${lang === 'en' ? 'Connectivity Diagnostics' : 'Chẩn đoán kết nối'} (${lastDiag.accountType || lastDiag.mode || '—'} · ${lastDiag.apiVersion || '—'})` }),
          el('span', { text: pickMsg(lastDiag) || lastDiag.error || '—' }),
          lastDiag.checks?.instrument?.data
            ? el('span', { text: `Precision: minQty=${lastDiag.checks.instrument.data.minTradeNum} · qtyScale=${lastDiag.checks.instrument.data.tradeNumScale} · priceScale=${lastDiag.checks.instrument.data.priceScale} · maxLev=${lastDiag.checks.instrument.data.maxLeverage}x` })
            : null,
        ])
      );
    }

    if (lastRecon) {
      const fs = lastRecon.fillsSummary || {};
      children.push(
        el('div', { class: `nexo-diag-box ${lastRecon.synced ? 'good' : 'bad'}` }, [
          el('strong', { text: `${lang === 'en' ? 'Reconciliation Preview (Read-Only)' : 'Xem trước đối soát (Chỉ đọc)'} · ${lastRecon.synced ? 'SYNCED' : 'MISMATCH'}` }),
          el('span', { text: pickMsg(lastRecon) || lastRecon.error || '—' }),
          el('span', { text: `Mismatch: ${lastRecon.mismatches?.length || 0} · Orphan: ${lastRecon.orphanPositions?.length || 0} · Duplicate: ${lastRecon.duplicateOrders?.length || 0} · Paper-only: ${lastRecon.paperOnlyPositions?.length || 0}` }),
          el('span', { text: `Fills: ${fs.count || 0} · Fees: ${fs.totalFees || 0} · Funding: ${fs.totalFunding || 0} · Realized: ${fs.realizedPnl || 0}` }),
        ])
      );
    }

    if (lastRisk?.risk) {
      const rk = lastRisk.risk;
      const m = rk.metrics || {};
      children.push(
        el('div', { class: `nexo-diag-box ${rk.locked ? 'bad' : 'good'}` }, [
          el('strong', { text: `${lang === 'en' ? 'Capital Protection Lock' : 'Khóa bảo vệ vốn'}: ${rk.triggerCode}` }),
          el('span', { text: pickMsg(rk) }),
          el('span', { text: `Base: ${m.base} · Cloud: ${m.cloudBalance} · BOT P/L: ${m.botNetPnl} · Limit: -${m.riskPct}% (-${m.lossLimitUsdt}) · Streak: ${m.lossStreak}` }),
          el('span', { text: `Cron: ${lastRisk.cronReadiness?.endpoint || '/api/bot?action=tick'} · CRON_SECRET: ${lastRisk.cronReadiness?.cronSecretConfigured ? 'SET' : 'UNSET'} · Auto-Restart: OFF` }),
          ...(rk.recoveryConditions || []).map((c) =>
            el('span', { text: `[${c.met ? '✓' : '○'}] ${lang === 'en' ? c.messageEn : c.messageVi}` })
          ),
        ])
      );
    }

    if (lastDemoTest) {
      children.push(
        el('div', { class: `nexo-diag-box ${lastDemoTest.ok ? 'good' : 'bad'}` }, [
          el('strong', { text: lang === 'en' ? 'Min-Size Demo Test Result' : 'Kết quả thử lệnh Demo tối thiểu' }),
          el('span', { text: pickMsg(lastDemoTest) || lastDemoTest.error || '—' }),
        ])
      );
    }

    host.replaceChildren(...children.filter(Boolean));
  }

  function renderExchangeStatus() {
    const pill = document.querySelector('.header-actions .pill');
    if (pill) {
      pill.textContent = exchangeChecked
        ? (exchangeInfo.mode === 'bitget-demo' ? 'BITGET DEMO' : (lang === 'en' ? 'PAPER · SIMULATED' : 'PAPER · TIỀN ẢO'))
        : (lang === 'en' ? 'CHECKING MODE' : 'ĐANG KIỂM TRA');
      pill.title = lang === 'en' ? 'Open account status' : 'Mở trạng thái tài khoản';
    }
    const mount = document.getElementById('exchangeModeBanner');
    if (mount) {
      const isDemo = exchangeInfo.mode === 'bitget-demo';
      mount.replaceChildren(
        el('span', { class: 'nexo-mode-pill', text: 'PAPER' }),
        el('span', { class: `nexo-mode-pill ${isDemo ? 'demo' : ''}`, text: isDemo ? `BITGET DEMO (${exchangeInfo.apiVersion || 'auto'})` : 'BITGET DEMO: STANDBY' }),
        el('span', { class: 'nexo-mode-pill lock', text: 'LIVE: LOCKED (OFF)' }),
        el('span', {
          text: isDemo
            ? (exchangeInfo.configured
                ? (exchangeInfo.connected ? (lang === 'en' ? 'Bitget Demo authenticated' : 'Bitget Demo đã xác thực') : (lang === 'en' ? 'Bitget Demo configured (run diagnostics)' : 'Đã cấu hình Bitget Demo (chạy kiểm tra)'))
                : (lang === 'en' ? 'Bitget Demo credentials missing' : 'Thiếu khóa Bitget Demo'))
            : (lang === 'en' ? 'Local Paper Simulation active' : 'Chế độ mô phỏng PAPER đang bật'),
        })
      );
    }
    const acct = document.getElementById('realAccountStatus');
    if (acct) {
      acct.textContent = `Adapter: ${String(exchangeInfo.mode || 'paper').toUpperCase()} (${exchangeInfo.apiVersion || 'paper'}) · PAPER_ONLY = true · LIVE_TRADING_ENABLED = false · Smart Hedging: OFF`;
    }
    renderAccountDashboard();
  }

  function wireEmergencyStop() {
    const btn = document.getElementById('emergencyStopBtn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      if (!confirm(lang === 'en' ? 'Trigger EMERGENCY STOP? This immediately halts BOT execution and invalidates pending ticks.' : 'Kích hoạt EMERGENCY STOP? Hệ thống sẽ dừng khẩn cấp BOT và hủy mọi nhịp thực thi đang chờ.')) {
        return;
      }
      document.getElementById('fStop')?.click();
      try {
        const res = await fetch('/api/bot?action=emergency-stop', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', ...CSRF_HEADER },
          body: JSON.stringify({ force: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          window.NexoNotify?.push('EMERGENCY STOP đã kích hoạt trên server.', 'bad');
        } else {
          window.NexoNotify?.push(data.message || 'Đã dừng cục bộ (cần đăng nhập để dừng khóa Cloud).', 'bad');
        }
      } catch {
        window.NexoNotify?.push('Đã dừng cục bộ (mất kết nối máy chủ).', 'bad');
      }
    });
  }

  function runStrategyLabOnLoadedBars() {
    const out = document.getElementById('strategyLabResults');
    const regimeEl = document.getElementById('strategyLabRegime');
    if (!out) return;
    const lab = window.NexoStrategyLab;
    const barsObj = window.NexoChartBridge?.getBars?.();
    if (!lab || !barsObj?.bars?.length || !barsObj?.ind) {
      out.textContent = 'Chưa có đủ nến thật đã tải từ biểu đồ. Hãy mở tab Giao dịch và chờ dữ liệu nến.';
      return;
    }
    const { bars, ind, ms } = barsObj;
    if (bars.length < 210) {
      out.textContent = `Hiện có ${bars.length} nến — cần tối thiểu 210 nến để khởi tạo EMA200 & chạy Strategy Lab.`;
      return;
    }
    // Build ATR14 series safely for regime & breakout checks.
    const atr = new Array(bars.length).fill(NaN);
    let trSum = 0;
    for (let i = 1; i < bars.length; i++) {
      const tr = Math.max(
        bars[i].h - bars[i].l,
        Math.abs(bars[i].h - bars[i - 1].c),
        Math.abs(bars[i].l - bars[i - 1].c)
      );
      if (i <= 14) {
        trSum += tr;
        if (i === 14) atr[i] = trSum / 14;
      } else {
        atr[i] = (atr[i - 1] * 13 + tr) / 14;
      }
    }
    const regime = lab.detectMarketRegime(bars, ind, bars.length - 1, atr);
    if (regimeEl) {
      regimeEl.textContent = `Trạng thái thị trường: ${regime.regime} (${regime.label}) · Biến động: ${regime.volatility} · Nến: ${bars.length}`;
    }

    const sim = lab.runParallelSimulation(bars, ind, atr, lab.STRATEGY_IDS, {
      base: 100,
      lev: 5,
      fee: 0.0006,
      slip: 0.0002,
      spread: 0.0001,
      funding: 0.0001,
      stepMs: ms || 900_000,
    });

    const table = el('table', {}, [
      el('thead', {}, [
        el('tr', {}, [
          'Chiến lược',
          'Số lệnh',
          'Win %',
          'Net P/L',
          'Return %',
          'PF',
          'Max DD %',
          'Chuỗi thua',
          'Phí USDT',
        ].map((h) => el('th', { text: h }))),
      ]),
      el(
        'tbody',
        {},
        sim.strategies.map((s) =>
          el('tr', {}, [
            el('td', { text: s.strategyId }),
            el('td', { text: String(s.trades) }),
            el('td', { text: `${Number(s.winRate || 0).toFixed(1)}%` }),
            el('td', {
              class: s.netProfit >= 0 ? 'good' : 'bad',
              text: `${s.netProfit >= 0 ? '+' : ''}${Number(s.netProfit || 0).toFixed(2)}`,
            }),
            el('td', {
              class: s.netReturnPct >= 0 ? 'good' : 'bad',
              text: `${s.netReturnPct >= 0 ? '+' : ''}${Number(s.netReturnPct || 0).toFixed(2)}%`,
            }),
            el('td', { text: Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞' }),
            el('td', { text: `${Number(s.maxDrawdownPct || 0).toFixed(2)}%` }),
            el('td', { text: String(s.maxLossStreak || 0) }),
            el('td', { text: Number(s.totalFees || 0).toFixed(2) }),
          ])
        )
      ),
    ]);
    out.replaceChildren(table);
  }

  function renderStrategyLabCards() {
    const host = document.getElementById('strategyLabCards');
    const lab = window.NexoStrategyLab;
    if (!host || !lab) return;
    const desc = {
      TREND_FOLLOWING: 'EMA20/89/200 + Supertrend + RSI + lọc Volume',
      BREAKOUT: 'Phá vỡ Donchian 20 nến có xác nhận ATR & Volume',
      PULLBACK: 'Hồi quy EMA20 trong xu hướng chính EMA89/200',
      MEAN_REVERSION: 'Giao dịch biên trong thị trường đi ngang (RSI/MFI)',
      MOMENTUM: 'Động lượng MACD + RSI + Supertrend đảo chiều',
      ORDER_FLOW: 'Chỉ kích hoạt khi có Order Book & Fills thật (không bịa dữ liệu)',
    };
    host.replaceChildren(
      ...lab.STRATEGY_IDS.map((id) =>
        el('div', { class: 'nexo-lab-card' }, [
          el('strong', { text: id }),
          el('span', { text: desc[id] || '' }),
        ])
      )
    );
  }

  function applyDeepLinkTab() {
    const params = new URLSearchParams(window.location.search);
    const target = params.get('tab') || (window.location.hash ? window.location.hash.slice(1) : '');
    if (!target) return;
    const btn = document.querySelector(`[data-tab="${target}"]`);
    if (btn) btn.click();
  }

  async function requestDailyReport() {
    let summaryText = '';
    try {
      const res = await fetch('/api/sync?action=daily-report', { credentials: 'include', cache: 'no-store' });
      if (res.ok) {
        const r = await res.json();
        summaryText = `Báo cáo 24h (${r.symbol}): Net ${r.netPnl24h >= 0 ? '+' : ''}${r.netPnl24h} USDT · Phí ${r.totalFees24h} · ${r.closedTrades24h} lệnh (Win ${r.winRate24h}%) · DD ${r.maxDrawdown24h} · BOT: ${r.botState}`;
      }
    } catch {}
    if (!summaryText) {
      const nav = document.getElementById('fNav')?.textContent || '—';
      const pnl = document.getElementById('fPnl')?.textContent || '—';
      const cnt = document.getElementById('fCount')?.textContent || '0';
      summaryText = `Tóm tắt cục bộ: Vốn ${nav} USDT · P/L phiên ${pnl} · Đã đóng ${cnt} lệnh (đăng nhập Cloud để xem báo cáo 24h từ Neon).`;
    }
    window.NexoNotify?.push(summaryText, 'info');
  }

  function init() {
    injectStyles();

    const themeBtn = document.getElementById('themeToggle');
    if (themeBtn) themeBtn.addEventListener('click', () => applyTheme(theme === 'dark' ? 'light' : 'dark'));

    const langBtn = document.getElementById('langToggle');
    if (langBtn) langBtn.addEventListener('click', () => applyLang(lang === 'vi' ? 'en' : 'vi'));

    const authBtn = document.querySelector('#nexoAuthGate button');
    if (authBtn) authBtn.addEventListener('click', openCloudAuth);

    const labRun = document.getElementById('strategyLabRun');
    if (labRun) labRun.addEventListener('click', runStrategyLabOnLoadedBars);

    const reportBtn = document.getElementById('noticeDailyReport');
    if (reportBtn) reportBtn.addEventListener('click', requestDailyReport);

    const modePill = document.querySelector('.header-actions .pill');
    if (modePill) {
      const openAccount = () => document.querySelector('[data-tab="realAccount"]')?.click();
      modePill.setAttribute('role', 'button');
      modePill.tabIndex = 0;
      modePill.addEventListener('click', openAccount);
      modePill.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openAccount(); }
      });
    }
    wireEmergencyStop();
    installAuthInterceptor();
    renderStrategyLabCards();
    applyTheme(theme);
    applyLang(lang);
    applyDeepLinkTab();
    refreshStatus();

    // Update gate smoothly whenever user logs in/out or Cloud sync updates balances
    window.addEventListener('nexo-auth-changed', refreshStatus);
    window.addEventListener('nexo-cloud-state', renderAccountDashboard);
    const dot = document.getElementById('cloudSyncDot');
    if (dot && typeof MutationObserver !== 'undefined') {
      const mo = new MutationObserver(() => refreshStatus());
      mo.observe(dot, { attributes: true, attributeFilter: ['class'] });
    }
    const timer = setInterval(refreshStatus, 60_000);
    if (typeof timer === 'object' && typeof timer?.unref === 'function') timer.unref();
  }

  window.NexoTerminalUI = {
    applyTheme,
    applyLang,
    getEntryBlock,
    getExecutionMode: () => exchangeChecked ? exchangeInfo.mode : null,
    getDemoPreflight: () => demoOverview && Date.now() - demoOverviewAt <= OVERVIEW_MAX_AGE ? demoOverview : null,
    refreshDemoPreflight: () => fetchDemoOverview(true),
    refreshStatus,
    runStrategyLabOnLoadedBars,
    requestDailyReport,
    getPushReadiness: () => ({
      supported: typeof Notification !== 'undefined',
      permission: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
      serviceWorker: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    }),
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
