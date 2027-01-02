'use strict';

(function (root) {
  if (typeof document === 'undefined') return;

  const MODES = [
    { id: 'simple', vi: 'Đơn giản', en: 'Simple' },
    { id: 'pro', vi: 'Chuyên nghiệp', en: 'Pro' },
    { id: 'autopilot', vi: 'AI Tự hành', en: 'AI Autopilot' },
  ];

  const state = {
    mode: 'pro',
    open: false,
    tab: 'overview',
    lang: 'vi',
    loading: false,
    intel: null,
    radar: null,
    radarFilter: 'ALL',
    radarSearch: '',
    stratFilter: 'ALL',
    copilotHistory: [],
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

  function detectLang() {
    const htmlLang = (document.documentElement.getAttribute('lang') || '').toLowerCase();
    return htmlLang.startsWith('en') ? 'en' : 'vi';
  }

  function isUnlocked() {
    return document.body && document.body.getAttribute('data-nexo-auth') !== 'locked';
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
    if (document.getElementById('nexoV8Style')) return;
    const style = el('style', { id: 'nexoV8Style' });
    style.textContent = [
      '.nv8-launcher{position:fixed;right:14px;bottom:14px;z-index:880;display:flex;align-items:center;gap:6px;background:rgba(13,20,33,.94);color:#e6eefb;border:1px solid rgba(56,189,248,.45);border-radius:999px;padding:7px 12px;font:600 12px/1 system-ui,-apple-system,sans-serif;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.35)}',
      '.nv8-launcher:hover{border-color:#38bdf8}',
      'body[data-nexo-auth="locked"] .nv8-launcher,body[data-nexo-auth="locked"] .nv8-drawer{display:none!important}',
      '.nv8-drawer{position:fixed;inset:0;z-index:940;background:rgba(5,10,18,.68);display:none;align-items:center;justify-content:center;padding:12px}',
      '.nv8-drawer.is-open{display:flex}',
      '.nv8-panel{width:min(1040px,100%);max-height:92vh;background:#0d1421;color:#e6eefb;border:1px solid rgba(148,163,184,.25);border-radius:14px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,.55);font-family:system-ui,-apple-system,sans-serif}',
      '.nv8-hdr{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;border-bottom:1px solid rgba(148,163,184,.18);background:#101929}',
      '.nv8-title{font-size:14px;font-weight:700;letter-spacing:.2px}',
      '.nv8-sub{font-size:11px;color:#94a3b8}',
      '.nv8-modes,.nv8-tabs{display:flex;flex-wrap:wrap;gap:6px}',
      '.nv8-tabs{padding:8px 14px;border-bottom:1px solid rgba(148,163,184,.14);background:#0b1220}',
      '.nv8-btn{background:#162235;color:#cbd5e1;border:1px solid rgba(148,163,184,.24);border-radius:8px;padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer}',
      '.nv8-btn.active{background:#0284c7;color:#fff;border-color:#38bdf8}',
      '.nv8-body{padding:14px;overflow-y:auto;overflow-x:hidden;flex:1;min-height:240px}',
      '.nv8-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-bottom:12px}',
      '.nv8-card{background:#111c2d;border:1px solid rgba(148,163,184,.18);border-radius:10px;padding:10px 12px}',
      '.nv8-k{font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:.3px}',
      '.nv8-v{font-size:16px;font-weight:700;margin-top:4px;word-break:break-word}',
      '.nv8-v.ok{color:#34d399}.nv8-v.warn{color:#fbbf24}.nv8-v.bad{color:#f87171}',
      '.nv8-list{display:flex;flex-direction:column;gap:8px}',
      '.nv8-row{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:9px 10px;background:#111c2d;border:1px solid rgba(148,163,184,.16);border-radius:8px;font-size:12px}',
      '.nv8-tag{display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:700;background:#1e293b;color:#cbd5e1;border:1px solid rgba(148,163,184,.25)}',
      '.nv8-tag.good{color:#34d399;border-color:rgba(52,211,153,.4)}.nv8-tag.bad{color:#f87171;border-color:rgba(248,113,113,.4)}.nv8-tag.warn{color:#fbbf24;border-color:rgba(251,191,36,.4)}',
      '.nv8-controls{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}',
      '.nv8-input{background:#0b1220;color:#e6eefb;border:1px solid rgba(148,163,184,.28);border-radius:8px;padding:7px 10px;font-size:12px;min-width:160px;flex:1}',
      '.nv8-note{font-size:11px;color:#94a3b8;line-height:1.45;margin-top:8px}',
      '.nv8-chat{display:flex;flex-direction:column;gap:8px;max-height:300px;overflow-y:auto;margin-bottom:10px}',
      '.nv8-msg{padding:8px 10px;border-radius:8px;font-size:12px;line-height:1.45;max-width:92%}',
      '.nv8-msg.user{align-self:flex-end;background:#0c4a6e;color:#e0f2fe}',
      '.nv8-msg.bot{align-self:flex-start;background:#162235;color:#e2e8f0;border:1px solid rgba(148,163,184,.2)}',
      'body[data-nexo-ui-mode="simple"] .nexo-pro-only{display:none!important}',
      '@media(max-width:640px){.nv8-launcher{right:10px;bottom:10px;padding:6px 10px;font-size:11px}.nv8-panel{max-height:95vh}.nv8-grid{grid-template-columns:1fr}}',
    ].join('\n');
    document.head.appendChild(style);
  }

  function applyMode(modeId) {
    state.mode = MODES.some((m) => m.id === modeId) ? modeId : 'pro';
    document.body.setAttribute('data-nexo-ui-mode', state.mode);
    render();
  }

  async function fetchIntelligence() {
    state.loading = true;
    state.error = null;
    render();
    try {
      const res = await fetch('/api/bot?action=v8-intelligence', {
        method: 'GET',
        credentials: 'same-origin',
        headers: authHeaders(),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        state.error = json.message || json.error || ('HTTP ' + res.status);
      } else {
        state.intel = json;
      }
    } catch {
      state.error = state.lang === 'en' ? 'Could not reach V8.0 intelligence API.' : 'Không kết nối được API trí tuệ V8.0.';
    } finally {
      state.loading = false;
      render();
    }
  }

  async function fetchRadar() {
    state.loading = true;
    state.error = null;
    render();
    try {
      const res = await fetch('/api/bot?action=v8-radar&frame=15m', {
        method: 'GET',
        credentials: 'same-origin',
        headers: authHeaders(),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        state.error = json.message || json.error || ('HTTP ' + res.status);
      } else {
        state.radar = json;
      }
    } catch {
      state.error = state.lang === 'en' ? 'Market radar unavailable.' : 'Không tải được Market Radar.';
    } finally {
      state.loading = false;
      render();
    }
  }

  async function askCopilot(queryText) {
    const q = String(queryText || '').trim();
    if (!q) return;
    state.copilotHistory.push({ role: 'user', text: q });
    render();
    try {
      const res = await fetch('/api/bot?action=v8-copilot', {
        method: 'POST',
        credentials: 'same-origin',
        headers: authHeaders(),
        body: JSON.stringify({ query: q, lang: state.lang }),
      });
      const json = await res.json();
      state.copilotHistory.push({
        role: 'bot',
        text: json.answer || json.message || (state.lang === 'en' ? 'Unable to answer.' : 'Không trả lời được.'),
      });
    } catch {
      const localEngine = root.NexoV8Engine;
      const fallback = localEngine
        ? localEngine.answerCopilotQuery(q, state.intel || {}, state.lang).answer
        : (state.lang === 'en' ? 'Copilot offline.' : 'Copilot đang ngoại tuyến.');
      state.copilotHistory.push({ role: 'bot', text: fallback });
    }
    render();
  }

  function renderOverview(body) {
    const en = state.lang === 'en';
    const d = state.intel;
    if (!d) {
      body.appendChild(el('div', { class: 'nv8-note', text: state.loading ? (en ? 'Loading V8.0 intelligence…' : 'Đang tải dữ liệu trí tuệ V8.0…') : (en ? 'Click Refresh to load live intelligence snapshot.' : 'Nhấn Làm mới để tải ảnh chụp trí tuệ V8.0.') }));
      return;
    }
    const g = d.guardian || { approved: false, blocks: [] };
    const p = d.portfolio || {};
    body.appendChild(el('div', { class: 'nv8-grid' }, [
      el('div', { class: 'nv8-card' }, [
        el('div', { class: 'nv8-k', text: en ? 'Extended BOT State' : 'Trạng thái BOT' }),
        el('div', { class: 'nv8-v ' + (d.extendedBotState === 'RISK_LOCKED' ? 'bad' : d.extendedBotState === 'WAITING_SIGNAL' ? 'ok' : 'warn'), text: d.extendedBotState || 'STOPPED' }),
      ]),
      el('div', { class: 'nv8-card' }, [
        el('div', { class: 'nv8-k', text: en ? 'Capital Guardian' : 'Bảo vệ vốn độc lập' }),
        el('div', { class: 'nv8-v ' + (g.approved ? 'ok' : 'bad'), text: g.approved ? (en ? 'APPROVED' : 'CHO PHÉP') : (en ? 'BLOCKED' : 'ĐANG CHẶN') }),
      ]),
      el('div', { class: 'nv8-card' }, [
        el('div', { class: 'nv8-k', text: en ? 'Market Regime' : 'Chế độ thị trường' }),
        el('div', { class: 'nv8-v', text: (d.regime?.regime || 'UNCERTAIN') + ' (' + (d.regime?.confidence ?? 0) + '%)' }),
      ]),
      el('div', { class: 'nv8-card' }, [
        el('div', { class: 'nv8-k', text: en ? 'Portfolio Exposure' : 'Phơi nhiễm danh mục' }),
        el('div', { class: 'nv8-v', text: (p.grossExposure ?? 0) + ' USDT · ' + (p.marginUtilizationPct ?? 0) + '%' }),
      ]),
      el('div', { class: 'nv8-card' }, [
        el('div', { class: 'nv8-k', text: en ? 'Strategy Library' : 'Thư viện chiến lược' }),
        el('div', { class: 'nv8-v ok', text: (d.strategySummary?.total ?? 24) + (en ? ' (0 Martingale)' : ' (0 Martingale)') }),
      ]),
      el('div', { class: 'nv8-card' }, [
        el('div', { class: 'nv8-k', text: en ? 'Live Trading' : 'Giao dịch tiền thật' }),
        el('div', { class: 'nv8-v bad', text: en ? 'DISABLED (SAFE)' : 'ĐÃ KHÓA (AN TOÀN)' }),
      ]),
    ]));
    if (g.blocks && g.blocks.length) {
      body.appendChild(el('div', { class: 'nv8-row' }, [
        el('span', { text: en ? 'Active Guardian Blocks:' : 'Lý do Guardian đang chặn:' }),
        el('span', { class: 'nv8-tag bad', text: g.blocks.join(', ') }),
      ]));
    }
    body.appendChild(el('div', {
      class: 'nv8-note',
      text: en ? (d.runtimeHonesty?.serverlessNoteEn || '') : (d.runtimeHonesty?.serverlessNoteVi || ''),
    }));
    body.appendChild(el('div', {
      class: 'nv8-note',
      text: en
        ? 'Mode: ' + state.mode.toUpperCase() + ' · All three modes share the exact same account, Neon state, and risk rules.'
        : 'Chế độ hiển thị: ' + state.mode.toUpperCase() + ' · Cả 3 chế độ dùng chung tài khoản, dữ liệu Neon và quy tắc rủi ro.',
    }));
  }

  function renderRadar(body) {
    const en = state.lang === 'en';
    const searchInput = el('input', {
      class: 'nv8-input',
      type: 'text',
      placeholder: en ? 'Search symbol…' : 'Tìm cặp coin…',
      value: state.radarSearch,
      on: { input: (e) => { state.radarSearch = e.target.value; render(); } },
    });
    const filterSel = el('select', {
      class: 'nv8-btn',
      on: { change: (e) => { state.radarFilter = e.target.value; render(); } },
    }, [
      el('option', { value: 'ALL', text: en ? 'All signals' : 'Tất cả tín hiệu' }),
      el('option', { value: 'LONG', text: 'LONG' }),
      el('option', { value: 'SHORT', text: 'SHORT' }),
      el('option', { value: 'NO_TRADE', text: 'NO_TRADE' }),
    ]);
    filterSel.value = state.radarFilter;
    const scanBtn = el('button', {
      class: 'nv8-btn active',
      text: en ? 'Scan Bitget Live' : 'Quét Bitget thực tế',
      on: { click: fetchRadar },
    });
    body.appendChild(el('div', { class: 'nv8-controls' }, [searchInput, filterSel, scanBtn]));

    if (!state.radar) {
      body.appendChild(el('div', { class: 'nv8-note', text: en ? 'Click "Scan Bitget Live" to load real public market candles for BTC/ETH/SOL/XRP/ZEC. Zero fake data.' : 'Nhấn "Quét Bitget thực tế" để phân tích nến công khai thật cho BTC/ETH/SOL/XRP/ZEC. Không dữ liệu giả.' }));
      return;
    }

    const q = state.radarSearch.trim().toUpperCase();
    const list = (state.radar.items || []).filter((item) => {
      if (q && !item.symbol.includes(q)) return false;
      if (state.radarFilter !== 'ALL' && item.direction !== state.radarFilter) return false;
      return true;
    });

    const wrap = el('div', { class: 'nv8-list' });
    for (const item of list) {
      const cls = item.direction === 'LONG' ? 'good' : item.direction === 'SHORT' ? 'bad' : 'warn';
      wrap.appendChild(el('div', { class: 'nv8-row' }, [
        el('div', {}, [
          el('strong', { text: item.symbol + ' ' }),
          el('span', { class: 'nv8-tag ' + cls, text: item.direction }),
          el('span', { class: 'nv8-tag', text: ' ' + item.regime }),
          el('div', { class: 'nv8-note', text: en ? item.explainEn : item.explainVi }),
        ]),
        el('div', {}, [
          el('span', { class: 'nv8-tag', text: (en ? 'Score ' : 'Điểm ') + item.signalScore + '/100' }),
          el('span', { class: 'nv8-tag', text: ' R:R ' + (item.expectedRR ?? 0) }),
        ]),
      ]));
    }
    if ((state.radar.unavailable || []).length) {
      for (const u of state.radar.unavailable) {
        wrap.appendChild(el('div', { class: 'nv8-row' }, [
          el('span', { text: u.symbol }),
          el('span', { class: 'nv8-tag bad', text: 'UNAVAILABLE' }),
        ]));
      }
    }
    body.appendChild(wrap);
    body.appendChild(el('div', {
      class: 'nv8-note',
      text: en
        ? 'Note: Internal heuristic score (0–100), NOT calibrated win probability.'
        : 'Lưu ý: Điểm đánh giá nội bộ (0–100), KHÔNG phải xác suất thắng đã hiệu chỉnh.',
    }));
  }

  function renderAgents(body) {
    const en = state.lang === 'en';
    const d = state.intel;
    const agents = d?.agents || (root.NexoV8Engine ? root.NexoV8Engine.AGENT_DEFS.map((a) => ({ ...a, status: 'IDLE', summaryVi: 'Nhấn Làm mới để chạy chu kỳ.', summaryEn: 'Click Refresh to run cycle.' })) : []);
    body.appendChild(el('div', { class: 'nv8-k', text: en ? '12-Agent Logical Orchestrator' : '12 Agent điều phối logic' }));
    const list = el('div', { class: 'nv8-list' });
    for (const a of agents) {
      const cls = a.status === 'OK' || a.status === 'APPROVED' || a.status === 'READY' ? 'good' : a.status === 'BLOCKED' ? 'bad' : 'warn';
      list.appendChild(el('div', { class: 'nv8-row' }, [
        el('div', {}, [
          el('strong', { text: a.index + '. ' + (en ? a.nameEn : a.nameVi) }),
          el('div', { class: 'nv8-note', text: en ? a.summaryEn : a.summaryVi }),
        ]),
        el('span', { class: 'nv8-tag ' + cls, text: a.status }),
      ]));
    }
    body.appendChild(list);

    const strategies = d?.strategySummary?.items || (root.NexoV8Engine ? root.NexoV8Engine.STRATEGY_REGISTRY : []);
    body.appendChild(el('div', { class: 'nv8-k', text: (en ? 'Strategy Registry (' : 'Thư viện chiến lược (') + strategies.length + ')' }));
    const stratWrap = el('div', { class: 'nv8-list' });
    for (const s of strategies) {
      const cls = s.status === 'CHAMPION' ? 'good' : s.status === 'CHALLENGER' ? 'warn' : '';
      stratWrap.appendChild(el('div', { class: 'nv8-row' }, [
        el('div', {}, [
          el('strong', { text: (en ? s.nameEn : s.nameVi) + ' (' + s.id + ')' }),
          el('div', { class: 'nv8-note', text: s.regimes.join(', ') + ' · ' + s.riskModel }),
        ]),
        el('span', { class: 'nv8-tag ' + cls, text: s.status }),
      ]));
    }
    body.appendChild(stratWrap);
  }

  function renderCopilot(body) {
    const en = state.lang === 'en';
    const prompts = en
      ? ['Why no trade?', 'BOT status', 'Risk status', 'Active strategy', 'Fee impact']
      : ['Tại sao không vào lệnh?', 'Trạng thái BOT', 'Rủi ro hiện tại', 'Chiến lược đang dùng', 'Chi phí giao dịch'];
    body.appendChild(el('div', { class: 'nv8-controls' }, prompts.map((p) =>
      el('button', { class: 'nv8-btn', text: p, on: { click: () => askCopilot(p) } })
    )));
    const chat = el('div', { class: 'nv8-chat' });
    if (!state.copilotHistory.length) {
      chat.appendChild(el('div', {
        class: 'nv8-msg bot',
        text: en
          ? 'Read-only deterministic Copilot ready. Zero paid API required, zero order execution authority, zero risk override.'
          : 'Copilot định lượng (chỉ đọc) sẵn sàng. Không tốn phí API, không có quyền đặt lệnh hay ghi đè quản trị rủi ro.',
      }));
    }
    for (const m of state.copilotHistory) {
      chat.appendChild(el('div', { class: 'nv8-msg ' + m.role, text: m.text }));
    }
    body.appendChild(chat);
    const input = el('input', {
      class: 'nv8-input',
      type: 'text',
      placeholder: en ? 'Ask about BOT, signal, risk…' : 'Hỏi về BOT, tín hiệu, rủi ro…',
      on: { keydown: (e) => { if (e.key === 'Enter' && input.value.trim()) { const v = input.value; input.value = ''; askCopilot(v); } } },
    });
    const sendBtn = el('button', {
      class: 'nv8-btn active',
      text: en ? 'Ask' : 'Hỏi',
      on: { click: () => { if (input.value.trim()) { const v = input.value; input.value = ''; askCopilot(v); } } },
    });
    body.appendChild(el('div', { class: 'nv8-controls' }, [input, sendBtn]));
  }

  function renderHelp(body) {
    const en = state.lang === 'en';
    const items = en
      ? [
          ['Paper vs Bitget Demo', 'Strictly isolated accounts and Neon profiles. Switching requires stopped BOT and flat verified exposure.'],
          ['Two-Step Safe Reverse', 'Closes existing position Reduce-Only first, confirms flat state, re-checks Capital Guardian, then opens opposite side.'],
          ['Capital Guardian', 'Server-enforced veto layer covering risk locks, leverage, exposure, spread, staleness, and consecutive loss limits.'],
          ['No Martingale Policy', 'Position sizing throttles down during losing streaks and high volatility. Never doubles down into losses.'],
          ['Whitepaper', 'Read /whitepaper.md for architecture, verified capabilities vs future research roadmap.'],
        ]
      : [
          ['Paper vs Bitget Demo', 'Tách biệt hoàn toàn tài khoản và hồ sơ Neon. Đổi chế độ yêu cầu dừng BOT và xác minh không còn vị thế/lệnh chờ.'],
          ['Đảo vị thế an toàn 2 bước', 'Đóng vị thế hiện tại bằng Reduce-Only trước, xác nhận đã đóng, kiểm tra Capital Guardian rồi mới mở chiều ngược lại.'],
          ['Capital Guardian', 'Tầng kiểm soát rủi ro phía server chặn khóa vốn, đòn bẩy, phơi nhiễm, spread giãn, dữ liệu cũ và chuỗi thua.'],
          ['Không Martingale', 'Tự giảm khối lượng khi gặp chuỗi thua hoặc biến động mạnh. Không bao giờ gấp thếp gồng lỗ.'],
          ['Whitepaper V8.0', 'Xem tài liệu /whitepaper.md để phân biệt rõ tính năng đã triển khai và lộ trình nghiên cứu.'],
        ];
    const list = el('div', { class: 'nv8-list' });
    for (const [k, v] of items) {
      list.appendChild(el('div', { class: 'nv8-row' }, [
        el('div', {}, [el('strong', { text: k }), el('div', { class: 'nv8-note', text: v })]),
      ]));
    }
    body.appendChild(list);
  }

  function render() {
    let drawer = document.getElementById('nexoV8Drawer');
    if (!drawer) {
      drawer = el('div', { id: 'nexoV8Drawer', class: 'nv8-drawer', on: { click: (e) => { if (e.target === drawer) { state.open = false; render(); } } } });
      document.body.appendChild(drawer);
    }
    drawer.classList.toggle('is-open', state.open && isUnlocked());
    if (!state.open) return;

    state.lang = detectLang();
    const en = state.lang === 'en';
    clear(drawer);

    const modeBtns = MODES.map((m) =>
      el('button', {
        class: 'nv8-btn' + (state.mode === m.id ? ' active' : ''),
        text: en ? m.en : m.vi,
        on: { click: () => applyMode(m.id) },
      })
    );
    const tabsDef = [
      { id: 'overview', vi: 'Tổng quan', en: 'Overview' },
      { id: 'radar', vi: 'Market Radar', en: 'Market Radar' },
      { id: 'agents', vi: '12 Agent & 24 Chiến lược', en: '12 Agents & 24 Strategies' },
      { id: 'copilot', vi: 'Copilot', en: 'Copilot' },
      { id: 'help', vi: 'Trợ giúp', en: 'Help' },
    ];
    const tabBtns = tabsDef.map((t) =>
      el('button', {
        class: 'nv8-btn' + (state.tab === t.id ? ' active' : ''),
        text: en ? t.en : t.vi,
        on: { click: () => { state.tab = t.id; render(); } },
      })
    );

    const body = el('div', { class: 'nv8-body' });
    if (state.error) {
      body.appendChild(el('div', { class: 'nv8-row' }, [el('span', { class: 'nv8-tag bad', text: state.error })]));
    }
    if (state.tab === 'overview') renderOverview(body);
    else if (state.tab === 'radar') renderRadar(body);
    else if (state.tab === 'agents') renderAgents(body);
    else if (state.tab === 'copilot') renderCopilot(body);
    else renderHelp(body);

    const panel = el('div', { class: 'nv8-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'NEXO V8.0 Intelligence OS' }, [
      el('div', { class: 'nv8-hdr' }, [
        el('div', {}, [
          el('div', { class: 'nv8-title', text: 'NEXO TRADE AI V8.0 · Simple Outside. Intelligent Inside.' }),
          el('div', { class: 'nv8-sub', text: en ? 'Research. Adapt. Trade. Protect. Improve. · LIVE=false' : 'Nghiên cứu. Thích nghi. Giao dịch. Bảo vệ. Cải tiến. · LIVE=false' }),
        ]),
        el('div', { class: 'nv8-modes' }, [
          ...modeBtns,
          el('button', { class: 'nv8-btn', text: en ? 'Refresh' : 'Làm mới', on: { click: fetchIntelligence } }),
          el('button', { class: 'nv8-btn', text: '✕', 'aria-label': 'Close', on: { click: () => { state.open = false; render(); } } }),
        ]),
      ]),
      el('div', { class: 'nv8-tabs' }, tabBtns),
      body,
    ]);
    drawer.appendChild(panel);
  }

  function mountLauncher() {
    injectStyles();
    if (document.getElementById('nexoV8Launcher')) return;
    const btn = el('button', {
      id: 'nexoV8Launcher',
      class: 'nv8-launcher',
      type: 'button',
      'aria-label': 'Open NEXO V8.0 Intelligence OS',
      on: {
        click: () => {
          state.open = true;
          render();
          if (!state.intel) fetchIntelligence();
        },
      },
    }, [el('span', { text: 'V8.0 AI OS' })]);
    document.body.appendChild(btn);
    document.body.setAttribute('data-nexo-ui-mode', state.mode);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountLauncher);
  } else {
    mountLauncher();
  }

  root.NexoV8OS = {
    open: () => { state.open = true; render(); if (!state.intel) fetchIntelligence(); },
    close: () => { state.open = false; render(); },
    setMode: applyMode,
    getState: () => ({ mode: state.mode, open: state.open, tab: state.tab }),
  };
})(typeof window === 'undefined' ? globalThis : window);
