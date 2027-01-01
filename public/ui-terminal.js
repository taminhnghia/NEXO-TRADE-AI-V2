'use strict';
(() => {
  // NEXO Trade AI V6.0 Turbo — Terminal UI Shell (Auth Gate, Emergency Stop, Strategy Lab, VI/EN, Theme, Daily Report).
  // Zero innerHTML. Paper Trading ONLY (LIVE_TRADING_ENABLED = false).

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
  let exchangeInfo = { mode: 'paper', configured: true, paperOnly: true, liveTradingEnabled: false };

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
.nexo-mode-pill.lock{background:#3a1d26;color:#ffb4c0;border-color:#9e465a}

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
    const pTitle = document.querySelector('.tradeRail .railPositionTitle h2');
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

  async function refreshStatus() {
    try {
      const res = await fetch('/api/auth?action=status', { credentials: 'include', cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        authState = {
          checked: true,
          authenticated: Boolean(data.authenticated),
          authExpired48h: Boolean(data.authExpired48h),
        };
      }
    } catch {}
    try {
      const exRes = await fetch('/api/bot?action=exchange-status', { cache: 'no-store' });
      if (exRes.ok) {
        const exData = await exRes.json();
        if (exData?.exchange) exchangeInfo = exData.exchange;
      }
    } catch {}
    renderAuthGate();
    renderExchangeStatus();
  }

  function renderExchangeStatus() {
    const mount = document.getElementById('exchangeModeBanner');
    if (mount) {
      mount.replaceChildren(
        el('span', { class: 'nexo-mode-pill', text: `MODE: ${String(exchangeInfo.mode || 'paper').toUpperCase()}` }),
        el('span', { class: 'nexo-mode-pill lock', text: 'LIVE: LOCKED (OFF)' }),
        el('span', { class: 'nexo-mode-pill', text: 'WITHDRAW: FORBIDDEN' }),
        el('span', {
          text: exchangeInfo.mode === 'bitget-demo'
            ? (exchangeInfo.configured ? 'Bitget Demo ready (server-side)' : 'Bitget Demo credentials missing')
            : 'Local Paper Simulation active',
        })
      );
    }
    const acct = document.getElementById('realAccountStatus');
    if (acct) {
      acct.textContent = `Adapter: ${String(exchangeInfo.mode || 'paper').toUpperCase()} · PAPER_ONLY = true · LIVE_TRADING_ENABLED = false · Smart Hedging: OFF`;
    }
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

    wireEmergencyStop();
    installAuthInterceptor();
    renderStrategyLabCards();
    applyTheme(theme);
    applyLang(lang);
    applyDeepLinkTab();
    refreshStatus();

    // Update gate smoothly whenever user logs in/out via Cloud modal
    window.addEventListener('nexo-auth-changed', refreshStatus);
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
