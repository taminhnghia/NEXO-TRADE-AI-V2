'use strict';
(() => {
  // NEXO Trade AI V10.0.0 — Neon-authoritative account and Cloud BOT controls.
  // Never import browser demo trading state into the Cloud automatically.
  // Session token is kept strictly in JS memory (never written to localStorage/sessionStorage).
  const AUTH_WARN_MS = 6 * 60 * 60 * 1000;
  const CSRF_HEADER = { 'X-Requested-With': 'NEXOTradeAI' };

  let bearerToken = null;
  let state = {
    open: false,
    loading: false,
    message: '',
    messageKind: 'info',
    auth: null,
    sync: null,
    bot: null,
    executionHealth: null,
    logs: [],
    sessions: [],
    storage: null,
    schemaReadiness: null,
    lastPulledAt: null,
  };
  let heartbeatTimer = null;
  let pollTimer = null;
  let pendingPull = null;
  let ready = false;
  let mutation = false;
  let authSubmitting = false;
  let statusReqSeq = 0;
  let pullSeq = 0;
  let syncRetryCount = 0;
  const MAX_SYNC_RETRIES = 3;
  let syncRetryTimer = null;
  let lastSyncError = '';
  let lastSyncErrorCode = '';
  let draftEmail = '';
  let draftPassword = '';
  let draftReauthPassword = '';
  let activeAuthField = null;
  let activeAuthSelStart = null;
  let activeAuthSelEnd = null;

  function canOpenNewOrdersFn() {
    const offset = Number(window.NexoServerClockOffset || 0);
    const serverNow = Date.now() + (Number.isFinite(offset) ? offset : 0);
    const deadline = Number(state.auth?.reauthDeadlineAt);
    const deadlineOk = Number.isFinite(deadline) && deadline > 0 ? deadline > serverNow : state.auth?.canOpenNewOrders === true;
    const schemaOk = state.schemaReadiness?.ready !== false;
    return (
      ready &&
      schemaOk &&
      state.auth?.authenticated === true &&
      state.auth.canOpenNewOrders === true &&
      !state.auth.authExpired48h &&
      deadlineOk
    );
  }
  function canProtectiveExitFn() {
    return ready && state.auth?.authenticated === true && !mutation && !state.loading;
  }
  function getSnapshot() {
    return {
      ready,
      workspace: ready ? state.sync : null,
      bot: ready ? state.bot : null,
      executionHealth: ready ? state.executionHealth : null,
      schemaReadiness: state.schemaReadiness ? { ...state.schemaReadiness } : null,
      auth: state.auth
        ? {
            authenticated: state.auth.authenticated === true,
            authExpired48h: state.auth.authExpired48h === true,
            canOpenNewOrders: state.auth.canOpenNewOrders === true,
            reauthDeadlineAt: state.auth.reauthDeadlineAt ?? null,
            remainingMs: state.auth.remainingMs ?? null,
            sessionId: state.auth.sessionId || null,
          }
        : null,
      storage: state.storage ? { ...state.storage } : null,
      lastSyncError,
      lastSyncErrorCode,
      syncRetryCount,
      maxSyncRetries: MAX_SYNC_RETRIES,
      lastPulledAt: state.lastPulledAt,
      canOpenNewOrders: canOpenNewOrdersFn(),
      canProtectiveExit: canProtectiveExitFn(),
    };
  }
  function clearSyncRetry() {
    if (syncRetryTimer) {
      clearTimeout(syncRetryTimer);
      syncRetryTimer = null;
    }
  }
  function scheduleSyncRetry(errorText, errorCode) {
    if (errorText) lastSyncError = errorText;
    if (errorCode) lastSyncErrorCode = errorCode;
    if (!state.auth?.authenticated || authSubmitting) return;
    if (syncRetryCount >= MAX_SYNC_RETRIES || syncRetryTimer) return;
    syncRetryCount += 1;
    const delayMs = 1000 * (2 ** (syncRetryCount - 1));
    syncRetryTimer = setTimeout(() => {
      syncRetryTimer = null;
      if (state.auth?.authenticated && !authSubmitting && !mutation) {
        pullSync(true);
      }
    }, delayMs);
    if (typeof syncRetryTimer === 'object' && typeof syncRetryTimer?.unref === 'function') {
      syncRetryTimer.unref();
    }
  }
  function publish() {
    window.dispatchEvent(new CustomEvent('nexo-cloud-state', { detail: getSnapshot() }));
  }
  function notifyAuthChanged() {
    window.dispatchEvent(new CustomEvent('nexo-auth-changed', {
      detail: {
        authenticated: state.auth?.authenticated === true,
        sessionId: state.auth?.sessionId || null,
        authExpired48h: state.auth?.authExpired48h === true,
      },
    }));
  }
  function formatApiError(r, fallback) {
    const statusLabel = Number(r?.status) > 0 ? `HTTP ${r.status}` : 'NETWORK';
    const rawCode = typeof r?.data?.error === 'string' && /^[A-Z0-9_:-]{2,64}$/i.test(r.data.error)
      ? r.data.error.toUpperCase()
      : '';
    const rawRef = typeof r?.data?.correlationId === 'string' && /^[a-f0-9-]{6,32}$/i.test(r.data.correlationId)
      ? r.data.correlationId
      : '';
    const msg = typeof r?.data?.message === 'string' && r.data.message.trim()
      ? r.data.message.trim()
      : fallback;
    const tag = rawCode ? `[${statusLabel} · ${rawCode}]` : `[${statusLabel}]`;
    return `${tag} ${msg}${rawRef ? ` (ref:${rawRef})` : ''}`;
  }
  function acceptWorkspace(ws) {
    if (ws?.state && (!state.sync || Number(ws.revision) >= Number(state.sync.revision))) state.sync = ws;
  }

  const fmtTime = (ts) =>
    Number.isFinite(Number(ts)) && Number(ts) > 0
      ? new Date(Number(ts)).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
      : '—';

  const fmtShortAge = (ts) => {
    if (!Number.isFinite(Number(ts)) || Number(ts) <= 0) return 'chưa có';
    const sec = Math.max(0, Math.floor((Date.now() - Number(ts)) / 1000));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    if (m < 60) return `${m}p`;
    return `${Math.floor(m / 60)}g`;
  };

  const fmtRemaining = (ms) => {
    const s = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h >= 1) return `${h}g ${m}p`;
    if (m >= 1) return `${m}p ${s % 60}s`;
    return `${s}s`;
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'style') node.style.cssText = String(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const ch of Array.isArray(children) ? children : [children]) {
      if (ch == null || ch === false) continue;
      node.append(typeof ch === 'string' ? document.createTextNode(ch) : ch);
    }
    return node;
  }

  function makeActionId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  async function api(url, opts = {}) {
    const { skipAuth = false, ...fetchOpts } = opts;
    const headers = {
      ...CSRF_HEADER,
      ...(fetchOpts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(!skipAuth && bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
      ...(fetchOpts.headers || {}),
    };
    let res;
    try {
      res = await fetch(url, {
        ...fetchOpts,
        credentials: 'same-origin',
        headers,
        body: fetchOpts.body && typeof fetchOpts.body !== 'string' ? JSON.stringify(fetchOpts.body) : fetchOpts.body,
      });
    } catch {
      return { ok: false, status: 0, data: { ok: false, error: 'NETWORK_ERROR', message: 'Mất kết nối máy chủ. Vui lòng thử lại.' } };
    }
    let rawText = '';
    try {
      rawText = await res.text();
    } catch {
      return { ok: false, status: res.status, data: { ok: false, error: 'READ_RESPONSE_FAILED', message: 'Không đọc được phản hồi từ máy chủ.' } };
    }
    let data = {};
    if (rawText && rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText);
        data = parsed && typeof parsed === 'object' ? parsed : { ok: false, error: 'INVALID_JSON_RESPONSE', message: 'Phản hồi server không hợp lệ.' };
      } catch {
        return {
          ok: false,
          status: res.status,
          data: {
            ok: false,
            error: 'INVALID_JSON_RESPONSE',
            message: `Phản hồi từ server không phải JSON hợp lệ (HTTP ${res.status}).`,
          },
        };
      }
    }
    return { ok: res.ok, status: res.status, data };
  }

  function setMsg(message, kind = 'info') {
    state.message = message || '';
    state.messageKind = kind;
    render();
  }

  function botVisualStatus() {
    if (!state.auth) return { dot: 'warn', text: 'Cloud: kết nối…', short: 'BOT: —' };
    if (state.storage && state.storage.connected === false) {
      return { dot: 'bad', text: 'Mất kết nối Cloud', short: 'Mất kết nối' };
    }
    if (!state.auth.authenticated) {
      return {
        dot: 'warn',
        text: state.auth.needsSetup ? 'Thiết lập Cloud' : 'Cloud · Chưa đăng nhập',
        short: 'BOT: —',
      };
    }
    if (!ready) {
      if (syncRetryTimer || (syncRetryCount > 0 && syncRetryCount < MAX_SYNC_RETRIES)) {
        return {
          dot: 'warn',
          text: `Đang thử đồng bộ (${syncRetryCount}/${MAX_SYNC_RETRIES})…`,
          short: 'Thử lại đồng bộ',
        };
      }
      return {
        dot: lastSyncErrorCode ? 'bad' : 'warn',
        text: lastSyncErrorCode ? `Chưa đồng bộ · ${lastSyncErrorCode}` : 'Đang đồng bộ dữ liệu Cloud…',
        short: lastSyncErrorCode || 'Chưa đồng bộ',
      };
    }
    if (state.auth.authExpired48h) {
      return { dot: 'bad', text: 'Hết hạn 48h', short: 'Tạm dừng mở mới' };
    }
    if (Number.isFinite(Number(state.auth.remainingMs)) && Number(state.auth.remainingMs) <= AUTH_WARN_MS) {
      return { dot: 'warn', text: `Sắp hết hạn · ${fmtRemaining(state.auth.remainingMs)}`, short: 'Sắp hết hạn 48h' };
    }
    const eff = state.executionHealth?.effectiveState || state.bot?.state || 'STOPPED';
    const healthy = state.executionHealth?.isHealthy !== false;
    const tickAge = fmtShortAge(state.executionHealth?.lastServerTickAt ?? state.bot?.lastServerHeartbeatAt ?? state.bot?.lastTickAt);
    if (eff === 'RUNNING' && healthy) {
      return { dot: 'ok', text: `BOT hoạt động · ${tickAge}`, short: 'Hoạt động' };
    }
    if (eff === 'STALE' || state.executionHealth?.tickOverdue) {
      return { dot: 'bad', text: `BOT mất kết nối · ${tickAge}`, short: 'Mất kết nối (quá hạn)' };
    }
    if (eff === 'PAUSED') {
      return { dot: 'warn', text: `BOT tạm dừng · ${tickAge}`, short: 'Tạm dừng' };
    }
    return {
      dot: (state.storage?.connected === true || state.auth.storageBackend === 'neon-postgres') ? 'ok' : 'warn',
      text: `Cloud · BOT dừng · ${tickAge}`,
      short: 'Tạm dừng',
    };
  }

  function injectStyles() {
    if (document.getElementById('nexoCloudStyles')) return;
    const style = el('style', { id: 'nexoCloudStyles' });
    style.textContent = `
#cloudSyncBtn{background:#182b39;border:1px solid #385264;color:#d5e8f2;border-radius:6px;padding:6px 9px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
#cloudSyncBtn:hover{border-color:#6be0c6;color:#8af0cd}
#cloudSyncDot{width:8px;height:8px;border-radius:50%;background:#6e8394;display:inline-block;flex-shrink:0}
#cloudSyncDot.ok{background:#6be0c6}
#cloudSyncDot.warn{background:#e9be72}
#cloudSyncDot.bad{background:#ff909e}
#cloudSyncPanel[hidden]{display:none!important}
#cloudSyncPanel{position:fixed;right:14px;top:52px;z-index:1350;width:min(440px,calc(100vw - 24px));max-height:calc(100dvh - 68px);display:flex;flex-direction:column;background:#101d2a;border:1px solid #3e596a;border-radius:12px;box-shadow:0 14px 40px #000b;color:#dceaf3;font-size:13px;overflow:hidden}
.nexo-cs-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 13px;background:#142332;border-bottom:1px solid #2b3f4e;flex-shrink:0}
.nexo-cs-head strong{font-size:14px;color:#edf7fb}
.nexo-cs-body{padding:12px 13px;overflow-y:auto;display:flex;flex-direction:column;gap:10px}
.nexo-cs-card{background:#0d1722;border:1px solid #293c4a;border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:7px}
.nexo-cs-card h4{margin:0;font-size:12px;letter-spacing:.03em;text-transform:uppercase;color:#8eb0c3;display:flex;justify-content:space-between;align-items:center;gap:6px}
.nexo-cs-cluster{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.nexo-cs-cell{background:#11202e;border:1px solid #263a49;border-radius:6px;padding:6px 7px;min-width:0}
.nexo-cs-cell span{display:block;font-size:10px;color:#89a4b6}
.nexo-cs-cell b{display:block;font-size:11px;color:#edf7fb;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.nexo-cs-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.nexo-cs-kv{display:flex;justify-content:space-between;gap:10px;font-size:12px;color:#b8cbd8}
.nexo-cs-kv b{color:#edf7fb;font-weight:600;text-align:right;font-variant-numeric:tabular-nums}
.nexo-cs-btn{background:#182b39;border:1px solid #3b5668;color:#dceaf3;border-radius:6px;padding:6px 10px;font-size:12px;cursor:pointer;min-height:32px}
.nexo-cs-btn:hover:not(:disabled){border-color:#6be0c6;color:#8af0cd}
.nexo-cs-btn:disabled{opacity:.48;cursor:not-allowed}
.nexo-cs-btn.primary{background:#174746;border-color:#4aa997;color:#c9fff0;font-weight:600}
.nexo-cs-btn.danger{background:#3a1d26;border-color:#8a4353;color:#ffc1ca}
.nexo-cs-input{width:100%;background:#09121b;border:1px solid #334a5a;color:#edf7fb;border-radius:6px;padding:7px 9px;font-size:13px}
.nexo-cs-msg{padding:8px 10px;border-radius:6px;font-size:12px;line-height:1.4;border:1px solid #355062;background:#122434;color:#d6e9f5}
.nexo-cs-msg.good{border-color:#3a8979;background:#10302b;color:#9ef2db}
.nexo-cs-msg.bad{border-color:#8a3d4d;background:#321720;color:#ffb4c0}
.nexo-cs-badge{font-size:10px;font-weight:700;padding:2px 6px;border-radius:4px;background:#1e3342;color:#b7d1df;letter-spacing:.03em;white-space:nowrap}
.nexo-cs-badge.good{background:#13443c;color:#7ef0d2}
.nexo-cs-badge.warn{background:#473818;color:#f3cb78}
.nexo-cs-badge.bad{background:#4b1f2a;color:#ffa3b0}
.nexo-cs-list{display:flex;flex-direction:column;gap:5px;max-height:140px;overflow-y:auto}
.nexo-cs-item{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11px;padding:5px 6px;background:#101e2b;border-radius:5px;border:1px solid #223544}
@media(max-width:650px){#cloudSyncBtn{font-size:10px;padding:4px 6px;gap:4px}#cloudSyncPanel{top:46px;right:8px;width:calc(100vw - 16px)}.nexo-cs-cluster{grid-template-columns:1fr}}
    `;
    document.head.append(style);
  }

  function updateButton() {
    const dot = document.getElementById('cloudSyncDot');
    const label = document.getElementById('cloudSyncLabel');
    if (!dot || !label) return;
    const vs = botVisualStatus();
    dot.className = vs.dot;
    label.textContent = vs.text;
  }

  async function refreshStatus() {
    const seq = ++statusReqSeq;
    const prevAuth = state.auth?.authenticated === true;
    const r = await api('/api/auth/status', { cache: 'no-store' });
    if (seq !== statusReqSeq || authSubmitting) return;
    if (!r.ok) {
      if (r.status === 401) bearerToken = null;
      state.auth = null;
      ready = false;
      publish();
      manageHeartbeat();
      state.storage = { connected: false, backend: 'neon-postgres', label: r.data?.message || 'Mất kết nối API/Cloud' };
      setMsg(formatApiError(r, 'Không kết nối được server API V10.0.0.'), 'bad');
      if (prevAuth) notifyAuthChanged();
      updateButton();
      return;
    }
    if (Number.isFinite(Number(r.data.serverNow))) {
      window.NexoServerClockOffset = Number(r.data.serverNow) - Date.now();
    }
    state.auth = r.data;
    state.sessions = Array.isArray(r.data.sessions) ? r.data.sessions : [];
    state.storage = {
      backend: r.data.storageBackend,
      label: r.data.storageLabel,
      connected: r.data.storageConnected,
    };
    if (r.data.authenticated === true) {
      if (!prevAuth) notifyAuthChanged();
      await pullSync(true);
    } else {
      // Clear any stale in-memory bearer token so it cannot override future cookie logins.
      clearSyncRetry();
      syncRetryCount = 0;
      lastSyncError = '';
      lastSyncErrorCode = '';
      bearerToken = null;
      state.sync = null;
      state.bot = null;
      state.executionHealth = null;
      state.logs = [];
      state.schemaReadiness = null;
      ready = false;
      publish();
      manageHeartbeat();
      if (prevAuth) notifyAuthChanged();
    }
    updateButton();
    render();
  }

  function pullSync(silent = false) {
    if (pendingPull) return pendingPull;
    pendingPull = doPullSync(silent).finally(() => { pendingPull = null; });
    return pendingPull;
  }

  async function doPullSync(silent = false) {
    const myPullSeq = ++pullSeq;
    const r = await api('/api/sync', { cache: 'no-store' });
    // Discard only if a newer pull started or user explicitly logged out while request was in flight.
    if (myPullSeq !== pullSeq) return null;
    if (!state.auth?.authenticated && r.data?.auth?.authenticated !== true) {
      return null;
    }
    if (!r.ok) {
      const errCode = typeof r.data?.error === 'string' ? r.data.error : `HTTP_${r.status || 0}`;
      const errText = formatApiError(r, 'Không tải được trạng thái Cloud.');
      lastSyncErrorCode = errCode;
      lastSyncError = errText;
      if (r.status === 401) {
        clearSyncRetry();
        syncRetryCount = 0;
        ready = false;
        bearerToken = null;
        state.sync = null; state.bot = null; state.executionHealth = null;
        if (state.auth) state.auth.authenticated = false;
        publish();
        manageHeartbeat();
        notifyAuthChanged();
      } else {
        ready = false;
        state.storage = {
          connected: false,
          backend: state.storage?.backend || 'neon-postgres',
          label: r.data?.message || 'Mất kết nối Cloud',
        };
        if (r.status === 0 || r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504) {
          scheduleSyncRetry(errText, errCode);
        }
        publish();
      }
      if (!silent) setMsg(errText, 'bad');
      updateButton();
      render();
      return null;
    }
    if (r.data?.ok === false) {
      const errCode = r.data.error || 'SYNC_NOT_OK';
      const errText = r.data.message || 'Phản hồi /api/sync trả về ok=false.';
      ready = false;
      scheduleSyncRetry(errText, errCode);
      publish();
      if (!silent) setMsg(errText, 'bad');
      updateButton();
      render();
      return null;
    }
    if (r.data.auth && r.data.auth.authenticated === true) {
      state.auth = state.auth ? { ...state.auth, ...r.data.auth } : { ...r.data.auth };
    }
    const wsState = r.data.workspace?.state;
    const storageConnected = r.data.storage?.connected === true;
    const storageBackend = r.data.storage?.backend;
    const backendAllowed = !storageBackend || storageBackend === 'neon-postgres';
    if (!wsState) {
      const errText = 'Thiếu dữ liệu workspace.state trong phản hồi /api/sync.';
      ready = false;
      state.storage = r.data.storage || state.storage;
      scheduleSyncRetry(errText, 'WORKSPACE_STATE_MISSING');
      publish();
      if (!silent) setMsg(errText, 'bad');
      updateButton();
      render();
      return null;
    }
    if (!storageConnected) {
      const errText = r.data.storage?.label || 'Cơ sở dữ liệu Neon chưa kết nối.';
      ready = false;
      state.storage = r.data.storage || state.storage;
      scheduleSyncRetry(errText, 'DATABASE_DISCONNECTED');
      publish();
      if (!silent) setMsg(errText, 'bad');
      updateButton();
      render();
      return null;
    }
    if (!backendAllowed) {
      const errText = `Backend lưu trữ không khớp (${storageBackend}).`;
      ready = false;
      lastSyncErrorCode = 'STORAGE_BACKEND_MISMATCH';
      lastSyncError = errText;
      state.storage = r.data.storage || state.storage;
      publish();
      if (!silent) setMsg(errText, 'bad');
      updateButton();
      render();
      return null;
    }
    acceptWorkspace(r.data.workspace);
    if (!state.bot || r.data.bot?.revision == null || Number(r.data.bot.revision) >= Number(state.bot.revision)) {
      state.bot = r.data.bot;
      state.executionHealth = r.data.executionHealth || null;
    }
    state.logs = Array.isArray(r.data.logs) ? r.data.logs : [];
    state.sessions = Array.isArray(r.data.sessions) ? r.data.sessions : [];
    state.storage = r.data.storage || state.storage;
    state.schemaReadiness = r.data.schemaReadiness || null;
    if (Number.isFinite(Number(r.data.serverNow))) {
      window.NexoServerClockOffset = Number(r.data.serverNow) - Date.now();
    }
    state.lastPulledAt = r.data.serverNow || Date.now();
    clearSyncRetry();
    syncRetryCount = 0;
    lastSyncError = '';
    lastSyncErrorCode = '';
    ready = true;
    publish();
    manageHeartbeat();
    if (!silent) setMsg(`Đã tải dữ liệu Cloud (rev ${state.sync.revision}).`, 'good');
    updateButton();
    render();
    return r.data;
  }

  async function recoverSync() {
    // Explicit non-destructive recovery: re-checks auth and pulls Cloud state without deleting history, clearing risk locks, or restarting BOT.
    clearSyncRetry();
    syncRetryCount = 0;
    lastSyncError = '';
    lastSyncErrorCode = '';
    setMsg('Đang khôi phục đồng bộ Paper Trading từ Neon (giữ nguyên lịch sử và khóa rủi ro)…', 'info');
    updateButton();
    render();
    await refreshStatus();
    if (state.auth?.authenticated && !ready) {
      await pullSync(false);
    }
    if (ready) {
      setMsg(`Khôi phục đồng bộ thành công (rev ${state.sync?.revision ?? '—'}). Khóa bảo vệ vốn và trạng thái BOT được giữ nguyên.`, 'good');
    } else if (lastSyncError) {
      setMsg(`Chưa khôi phục được: ${lastSyncError}`, 'bad');
    }
    updateButton();
    render();
    return {
      ok: ready,
      ready,
      revision: state.sync?.revision ?? null,
      lastSyncError,
      lastSyncErrorCode,
    };
  }

  async function tradeAction(action, detail = {}) {
    if (!ready || !state.auth?.authenticated || mutation || state.loading) return { ok: false, message: 'Cloud chưa sẵn sàng hoặc đang xử lý thao tác khác.' };
    if (action === 'place-chart-order') {
      const block = window.NexoTerminalUI?.getEntryBlock?.(detail.pair || state.sync?.state?.pair);
      if (block) return { ok: false, message: block };
    }
    mutation = true;
    const sessionId = state.auth.sessionId;
    try {
      const r = await api('/api/sync/' + action, {
        method: 'POST', body: { ...detail, expectedRevision: state.sync.revision, expectedMode: window.NexoTerminalUI?.getExecutionMode?.() },
      });
      if (sessionId !== state.auth?.sessionId || !state.auth?.authenticated) return { ok: false, message: 'Phiên đã thay đổi.' };
      if (!r.ok || r.data?.ok !== true) {
        await pullSync(true);
        return { ok: false, message: r.data?.message || 'Máy chủ chưa xác nhận thao tác.' };
      }
      acceptWorkspace(r.data.workspace);
      publish();
      await pullSync(true);
      return r.data;
    } finally { mutation = false; }
  }

  async function sendBotAction(action, extra = {}) {
    if (state.loading || mutation || (!ready && !['stop', 'pause', 'emergency-stop'].includes(action))) return { ok: false, message: 'Cloud chưa sẵn sàng.' };
    if (['start', 'resume'].includes(action)) {
      const block = window.NexoTerminalUI?.getEntryBlock?.(state.sync?.state?.pair);
      if (block) return { ok: false, message: block };
    }
    state.loading = true;
    render();
    const r = await api(`/api/bot/${action}`, {
      method: 'POST',
      body: { actionId: makeActionId(action), ...extra, expectedMode: window.NexoTerminalUI?.getExecutionMode?.() },
    });
    state.loading = false;
    if (!r.ok) {
      if (r.data?.bot) state.bot = r.data.bot;
      if (r.data?.executionHealth) state.executionHealth = r.data.executionHealth;
      setMsg(r.data?.message || `Thao tác ${action.toUpperCase()} không thành công.`, 'bad');
      updateButton();
      await pullSync(true);
      return { ok: false, message: r.data?.message || 'Máy chủ từ chối thao tác BOT.' };
    }
    state.bot = r.data.bot;
    state.executionHealth = r.data.executionHealth || state.executionHealth;
    setMsg(`Trạng thái BOT: ${state.bot.state}${r.data.idempotent ? ' (idempotent)' : ''}.`, 'good');
    publish();
    manageHeartbeat();
    await pullSync(true);
    return r.data;
  }

  async function runServerTick() {
    state.loading = true;
    render();
    const r = await api('/api/bot/tick', {
      method: 'POST',
      body: { execId: makeActionId('manual') },
    });
    state.loading = false;
    if (!r.ok) {
      setMsg(r.data?.message || 'Nhịp server chưa thực thi được.', 'bad');
      await pullSync(true);
      return;
    }
    const detail = r.data.skipped
      ? `Bỏ qua nhịp (${r.data.reason}).`
      : `Đã thực thi nhịp server (fence #${r.data.fencingToken ?? '—'}) · ${r.data.actionsTaken?.length || 0} thao tác.`;
    setMsg(detail, 'good');
    await pullSync(true);
  }

  async function revokeSession(sessionId) {
    const r = await api(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    if (!r.ok) {
      setMsg(r.data?.message || 'Không thu hồi được phiên.', 'bad');
      return;
    }
    setMsg('Đã thu hồi phiên thiết bị.', 'good');
    if (sessionId === state.auth?.sessionId) {
      bearerToken = null;
      draftPassword = '';
      draftReauthPassword = '';
      if (state.auth) state.auth.authenticated = false;
      notifyAuthChanged();
      await refreshStatus();
    } else {
      await pullSync(true);
    }
  }

  // Browser presence heartbeat only — never extends 48h auth and never fakes server execution health.
  function manageHeartbeat() {
    const shouldBeat =
      state.auth?.authenticated &&
      state.bot?.state === 'RUNNING' &&
      state.bot?.ownerSessionId === state.auth?.sessionId;
    if (shouldBeat && !heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        api('/api/bot/heartbeat', { method: 'POST', body: { actionId: makeActionId('hb') } })
          .then((r) => {
            if (r.ok && r.data?.bot && (!state.bot || Number(r.data.bot.revision) >= Number(state.bot.revision))) {
              state.bot = r.data.bot;
              if (r.data.executionHealth) state.executionHealth = r.data.executionHealth;
              updateButton();
            }
          })
          .catch(() => {});
      }, 15_000);
    } else if (!shouldBeat && heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function renderUnifiedCluster(container) {
    const vs = botVisualStatus();
    const authLabel = !state.auth
      ? 'Đang kiểm tra…'
      : !state.auth.authenticated
        ? 'Chưa đăng nhập'
        : state.auth.authExpired48h
          ? 'Hết hạn 48h'
          : 'Đã xác thực 48h';
    const cloudLabel =
      state.storage?.connected === false
        ? 'Mất kết nối'
        : ready && state.sync
          ? `Neon đã đồng bộ (rev ${state.sync.revision})`
          : state.storage?.backend === 'neon-postgres' && state.storage?.connected === true
            ? (lastSyncErrorCode ? `Lỗi sync: ${lastSyncErrorCode}` : 'Đang đồng bộ…')
            : state.storage?.backend === 'neon-postgres'
              ? 'Chờ Neon'
              : 'Preview cục bộ';
    const riskLabel = !ready
      ? 'Chưa kiểm tra'
      : state.sync?.state?.locked
        ? 'Đã khóa rủi ro'
        : 'An toàn';
    const manualLabel = !ready
      ? 'Chờ đồng bộ'
      : canOpenNewOrdersFn()
        ? (state.sync?.state?.positions?.['Thủ công'] ? 'Đang có vị thế (mở/đóng)' : 'Cho phép mở & đóng')
        : state.auth?.authenticated
          ? 'Chỉ đóng & chỉnh SL/TP'
          : 'Cần đăng nhập';
    const lastTick = state.executionHealth?.lastServerTickAt ?? state.bot?.lastServerHeartbeatAt ?? state.bot?.lastTickAt;
    const tickSummary = lastTick ? `${fmtShortAge(lastTick)} trước` : 'Chưa có nhịp';
    const badgeClass = vs.dot === 'ok' ? 'good' : vs.dot === 'bad' ? 'bad' : 'warn';

    container.append(
      el('div', { class: 'nexo-cs-card' }, [
        el('h4', {}, [
          el('span', { text: 'Trạng thái Cloud & BOT' }),
          el('span', { class: `nexo-cs-badge ${badgeClass}`, text: vs.short }),
        ]),
        el('div', { class: 'nexo-cs-cluster' }, [
          el('div', { class: 'nexo-cs-cell' }, [
            el('span', { text: 'Cloud đồng bộ' }),
            el('b', { text: cloudLabel, title: state.storage?.label || cloudLabel }),
          ]),
          el('div', { class: 'nexo-cs-cell' }, [
            el('span', { text: 'BOT server' }),
            el('b', { text: vs.short }),
          ]),
          el('div', { class: 'nexo-cs-cell' }, [
            el('span', { text: 'Nhịp server' }),
            el('b', { text: tickSummary, title: fmtTime(lastTick) }),
          ]),
        ]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Xác thực' }), el('b', { text: authLabel })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Bảo vệ vốn' }), el('b', { style: `color:${state.sync?.state?.locked ? '#ffa3b0' : '#7ef0d2'}`, text: riskLabel })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Thủ công (Paper)' }), el('b', { text: manualLabel })]),
        lastSyncError && !ready
          ? el('div', { class: 'nexo-cs-msg bad', text: `${lastSyncErrorCode ? `[${lastSyncErrorCode}] ` : ''}${lastSyncError}` })
          : null,
        state.auth?.authenticated && !ready
          ? el('div', { class: 'nexo-cs-row' }, [
              el('button', {
                class: 'nexo-cs-btn primary',
                type: 'button',
                disabled: state.loading,
                text: 'Khôi phục đồng bộ Paper',
                onclick: () => recoverSync(),
              }),
            ])
          : null,
        state.schemaReadiness?.ready === false
          ? el('div', {
              class: 'nexo-cs-msg bad',
              text: `DB_SCHEMA_MISSING: Thiếu ${[...(state.schemaReadiness.missingTables || []), ...(state.schemaReadiness.missingColumns || []), ...(state.schemaReadiness.rlsIssues || [])].join(', ') || 'bảng Neon'}. Chạy ${state.schemaReadiness.requiredMigration || 'neon/005_v621_consolidated_idempotent.sql'} trước khi mở lệnh.`,
            })
          : null,
        state.executionHealth?.reason
          ? el('div', { class: 'nexo-cs-msg bad', text: state.executionHealth.reason })
          : null,
      ])
    );
  }

  function renderAuthSection(container) {
    const auth = state.auth;
    if (!auth) {
      container.append(el('div', { class: 'nexo-cs-card' }, [el('p', { text: 'Đang kiểm tra trạng thái server V10.0.0…' }), el('button', { class: 'nexo-cs-btn', type: 'button', text: 'Kiểm tra lại kết nối', onclick: refreshStatus })]));
      return;
    }

    if (!auth.authenticated) {
      const bindField = (node, fieldName, getter, setter) => {
        node.value = getter();
        node.setAttribute('data-nexo-field', fieldName);
        node.addEventListener('input', () => setter(node.value));
        node.addEventListener('focus', () => {
          activeAuthField = fieldName;
          activeAuthSelStart = node.selectionStart;
          activeAuthSelEnd = node.selectionEnd;
        });
        node.addEventListener('keyup', () => {
          activeAuthSelStart = node.selectionStart;
          activeAuthSelEnd = node.selectionEnd;
        });
        node.addEventListener('click', () => {
          activeAuthSelStart = node.selectionStart;
          activeAuthSelEnd = node.selectionEnd;
        });
        node.addEventListener('blur', () => {
          if (activeAuthField === fieldName && !authSubmitting) activeAuthField = null;
        });
      };

      const emailInput = el('input', {
        class: 'nexo-cs-input',
        type: 'email',
        placeholder: 'email@example.com',
        autocomplete: 'email',
      });
      bindField(emailInput, 'email', () => draftEmail, (v) => { draftEmail = v; });

      const passInput = el('input', {
        class: 'nexo-cs-input',
        type: 'password',
        placeholder: auth.needsSetup
          ? 'Tạo mật khẩu quản trị (≥ 8 ký tự)'
          : auth.hasEnvPasscode
            ? 'Nhập ADMIN_PASSCODE máy chủ'
            : 'Nhập mật khẩu',
        autocomplete: 'off',
      });
      bindField(passInput, 'password', () => draftPassword, (v) => { draftPassword = v; });

      const submit = async () => {
        if (authSubmitting) return;
        authSubmitting = true;
        state.loading = true;
        const emailVal = draftEmail.trim();
        const passVal = draftPassword;
        const endpoint = auth.needsSetup ? '/api/auth/setup' : '/api/auth/login';
        render();
        try {
          const r = await api(endpoint, {
            method: 'POST',
            skipAuth: true,
            body: { email: emailVal, password: passVal },
          });
          if (!r.ok || r.data?.ok !== true || r.data?.authenticated !== true) {
            state.loading = false;
            authSubmitting = false;
            setMsg(formatApiError(r, 'Đăng nhập thất bại.'), 'bad');
            return;
          }
          draftPassword = '';
          activeAuthField = null;
          bearerToken = r.data.token || null;
          state.auth = r.data;
          state.sessions = Array.isArray(r.data.sessions) ? r.data.sessions : [];
          state.loading = false;
          authSubmitting = false;
          notifyAuthChanged();
          setMsg(
            auth.needsSetup
              ? 'Đã thiết lập tài khoản & mở phiên 48h (BOT không tự khởi động).'
              : 'Đăng nhập thành công — hiệu lực mở lệnh 48h (BOT không tự khởi động).',
            'good'
          );
          updateButton();
          await pullSync(true);
        } finally {
          authSubmitting = false;
          state.loading = false;
        }
      };
      passInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (!authSubmitting && !state.loading) submit();
        }
      });

      container.append(
        el('div', { class: 'nexo-cs-card' }, [
          el('h4', {}, [
            el('span', { text: auth.needsSetup ? 'Thiết lập lần đầu (V10.0.0)' : 'Đăng nhập bảo mật (48h)' }),
            el('span', { class: 'nexo-cs-badge warn', text: 'PAPER_ONLY' }),
          ]),
          !auth.hasEnvPasscode || auth.needsSetup ? emailInput : null,
          passInput,
          el('button', {
            class: 'nexo-cs-btn primary',
            type: 'button',
            disabled: state.loading || authSubmitting,
            text: authSubmitting
              ? 'Đang xác thực…'
              : auth.needsSetup
                ? 'Tạo tài khoản & khóa thiết lập'
                : 'Đăng nhập',
            onclick: submit,
          }),
          el('div', {
            style: 'font-size:11px;color:#93adbe;line-height:1.4',
            text: 'Token phiên chỉ giữ trong bộ nhớ. Đăng nhập không tự khởi động BOT. Giao dịch thật luôn OFF.',
          }),
        ])
      );
      return;
    }

    const expiringSoon =
      !auth.authExpired48h &&
      Number.isFinite(Number(auth.remainingMs)) &&
      Number(auth.remainingMs) <= AUTH_WARN_MS;
    const badgeClass = auth.authExpired48h ? 'bad' : expiringSoon ? 'warn' : 'good';
    const badgeText = auth.authExpired48h ? 'HẾT HẠN 48H' : `CÒN ${fmtRemaining(auth.remainingMs)}`;
    const card = el('div', { class: 'nexo-cs-card' }, [
      el('h4', {}, [
        el('span', { text: 'Xác thực 48 giờ' }),
        el('span', { class: `nexo-cs-badge ${badgeClass}`, text: badgeText }),
      ]),
      el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Tài khoản' }), el('b', { text: auth.email || '—' })]),
      el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Thiết bị' }), el('b', { text: auth.deviceLabel || '—' })]),
      el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Hạn mở lệnh 48h' }), el('b', { text: fmtTime(auth.reauthDeadlineAt) })]),
      el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Giao dịch thật' }), el('b', { style: 'color:#7ef0d2', text: 'OFF (PAPER_ONLY)' })]),
      expiringSoon
        ? el('div', {
            class: 'nexo-cs-msg',
            text: `Cảnh báo: phiên xác thực sắp hết hạn sau ${fmtRemaining(auth.remainingMs)}. Hãy đăng nhập lại trước hạn để BOT không bị tạm dừng mở lệnh mới.`,
          })
        : null,
      el('div', { class: 'nexo-cs-row' }, [
        el('button', { class: 'nexo-cs-btn', text: 'Làm mới', onclick: () => pullSync(false) }),
        el('button', {
          class: 'nexo-cs-btn danger',
          text: 'Đăng xuất',
          onclick: async () => {
            const r = await api('/api/auth/logout', { method: 'POST' });
            if (!r.ok) { setMsg(formatApiError(r, 'Chưa đăng xuất được.'), 'bad'); return; }
            bearerToken = null; ready = false; draftPassword = ''; draftReauthPassword = ''; activeAuthField = null;
            state.auth = null; state.sync = null; state.bot = null; state.executionHealth = null;
            publish();
            notifyAuthChanged();
            manageHeartbeat();
            setMsg('Đã đăng xuất phiên hiện tại.', 'info');
            await refreshStatus();
          },
        }),
      ]),
    ]);

    if (auth.authExpired48h || expiringSoon) {
      const rePass = el('input', {
        class: 'nexo-cs-input',
        type: 'password',
        autocomplete: 'off',
        placeholder: auth.authExpired48h
          ? 'Nhập mật khẩu để gia hạn 48h'
          : 'Nhập mật khẩu để chủ động gia hạn trước hạn',
      });
      rePass.value = draftReauthPassword;
      rePass.setAttribute('data-nexo-field', 'reauth-password');
      rePass.addEventListener('input', () => { draftReauthPassword = rePass.value; });
      rePass.addEventListener('focus', () => {
        activeAuthField = 'reauth-password';
        activeAuthSelStart = rePass.selectionStart;
        activeAuthSelEnd = rePass.selectionEnd;
      });
      rePass.addEventListener('blur', () => {
        if (activeAuthField === 'reauth-password' && !authSubmitting) activeAuthField = null;
      });
      const submitReauth = async () => {
        if (authSubmitting) return;
        authSubmitting = true;
        state.loading = true;
        const passVal = draftReauthPassword;
        render();
        try {
          const r = await api('/api/auth/login', {
            method: 'POST',
            skipAuth: true,
            body: { email: auth.email, password: passVal },
          });
          if (!r.ok || r.data?.ok !== true || r.data?.authenticated !== true) {
            state.loading = false;
            authSubmitting = false;
            setMsg(formatApiError(r, 'Xác thực lại thất bại.'), 'bad');
            return;
          }
          draftReauthPassword = '';
          activeAuthField = null;
          bearerToken = r.data.token || null;
          state.auth = r.data;
          state.sessions = Array.isArray(r.data.sessions) ? r.data.sessions : state.sessions;
          state.loading = false;
          authSubmitting = false;
          notifyAuthChanged();
          setMsg('Đã gia hạn xác thực 48 giờ (BOT vẫn giữ nguyên trạng thái, không tự chạy lại).', 'good');
          updateButton();
          await pullSync(true);
        } finally {
          authSubmitting = false;
          state.loading = false;
        }
      };
      rePass.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (!authSubmitting && !state.loading) submitReauth();
        }
      });
      if (auth.authExpired48h) {
        card.append(
          el('div', {
            class: 'nexo-cs-msg bad',
            text: 'Đã quá giới hạn 48 giờ: server đã ngừng mở lệnh mới. Bạn vẫn quản lý SL/TP, đóng vị thế và dừng BOT.',
          })
        );
      }
      card.append(
        rePass,
        el('button', {
          class: 'nexo-cs-btn primary',
          type: 'button',
          disabled: state.loading || authSubmitting,
          text: authSubmitting ? 'Đang xác thực…' : 'Xác thực lại 48h',
          onclick: submitReauth,
        })
      );
    }

    container.append(card);
  }

  function renderBotCard(container) {
    if (!ready || !state.auth?.authenticated || !state.bot) return;
    const b = state.bot;
    const eh = state.executionHealth;
    const mine = b.ownerSessionId && b.ownerSessionId === state.auth.sessionId;
    const leaseRemain = b.leaseUntil ? Math.max(0, b.leaseUntil - Date.now()) : 0;
    const eff = eh?.effectiveState || b.state;
    const badgeClass = eff === 'RUNNING' && eh?.isHealthy ? 'good' : eff === 'PAUSED' ? 'warn' : eff === 'STALE' ? 'bad' : '';
    const expired48 = !!state.auth.authExpired48h;
    const targetHit = !!state.sync?.state?.targetHit;
    const capitalLocked = !!state.sync?.state?.locked;

    container.append(
      el('div', { class: 'nexo-cs-card' }, [
        el('h4', {}, [
          el('span', { text: 'ONE BOT – ONE SESSION' }),
          el('span', { class: `nexo-cs-badge ${badgeClass}`, text: eff }),
        ]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Runtime / Fencing' }), el('b', { text: `${b.runtimeMode} · #${b.fencingToken || 0}` })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Thiết bị giữ khóa' }), el('b', { text: b.ownerDevice ? `${b.ownerDevice}${mine ? ' (này)' : ''}` : 'Không có' })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Nhịp server gần nhất' }), el('b', { text: `${b.tickCount || 0} · ${fmtTime(eh?.lastServerTickAt ?? b.lastServerHeartbeatAt ?? b.lastTickAt)}` })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Heartbeat trình duyệt' }), el('b', { text: `${fmtTime(b.lastClientHeartbeatAt)}${b.leaseUntil ? ' (' + fmtRemaining(leaseRemain) + ')' : ''}` })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Mục tiêu lợi nhuận' }), el('b', { style: `color:${targetHit ? '#7ef0d2' : '#b8cbd8'}`, text: targetHit ? 'Đã đạt (vẫn tìm tín hiệu)' : 'Chưa đạt' })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Khóa bảo vệ vốn' }), el('b', { style: `color:${capitalLocked ? '#ffa3b0' : '#7ef0d2'}`, text: capitalLocked ? 'Đã khóa rủi ro' : 'An toàn' })]),
        b.lastError ? el('div', { class: 'nexo-cs-msg bad', text: b.lastError }) : null,
        el('div', { class: 'nexo-cs-row' }, [
          el('button', {
            class: 'nexo-cs-btn primary',
            disabled: state.loading || expired48 || capitalLocked || b.state === 'RUNNING',
            text: b.state === 'PAUSED' ? 'Tiếp tục BOT' : 'Chạy cấu hình đã lưu',
            onclick: () => sendBotAction(b.state === 'PAUSED' ? 'resume' : 'start'),
          }),
          el('button', {
            class: 'nexo-cs-btn',
            disabled: state.loading || b.state !== 'RUNNING',
            text: 'Tạm dừng',
            onclick: () => sendBotAction('pause'),
          }),
          el('button', {
            class: 'nexo-cs-btn danger',
            disabled: state.loading || b.state === 'STOPPED',
            text: 'Dừng & Mở khóa',
            onclick: () =>
              sendBotAction('stop', {
                force: !mine && b.ownerSessionId ? confirm('Thiết bị khác đang giữ khóa. Dừng bắt buộc?') : false,
              }),
          }),
          el('button', {
            class: 'nexo-cs-btn danger',
            disabled: state.loading,
            title: 'Dừng khẩn cấp BOT, hủy nhịp tick đang chạy và giải phóng khóa (kể cả khi hết hạn 48h)',
            text: 'EMERGENCY STOP',
            onclick: () => {
              if (confirm('Dừng khẩn cấp BOT và giải phóng khóa ngay lập tức? Vị thế đang mở vẫn giữ nguyên để bạn xử lý.')) {
                sendBotAction('emergency-stop', { force: true });
              }
            },
          }),
          el('button', {
            class: 'nexo-cs-btn',
            disabled: state.loading || expired48 || !b.ownerSessionId || mine,
            text: 'Tiếp quản khóa',
            onclick: () =>
              sendBotAction('takeover', {
                force: leaseRemain > 0 ? confirm('Phiên cũ chưa hết hạn lease. Bạn muốn tiếp quản ngay?') : false,
              }),
          }),
          el('button', {
            class: 'nexo-cs-btn',
            disabled: state.loading,
            text: 'Chạy 1 nhịp server',
            onclick: runServerTick,
          }),
        ]),
      ])
    );
  }

  function renderSyncCard(container) {
    if (!ready || !state.auth?.authenticated || !state.sync) return;
    const s = state.sync.state || {};
    container.append(
      el('div', { class: 'nexo-cs-card' }, [
        el('h4', {}, [
          el('span', { text: 'Đồng bộ Desktop ↔ Mobile' }),
          el('span', { class: 'nexo-cs-badge', text: `REV ${state.sync.revision}` }),
        ]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Vốn / Số dư Cloud' }), el('b', { text: `${Number(s.base || 0).toFixed(2)} / ${Number(s.cash || 0).toFixed(2)} USDT` })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Vị thế đang mở' }), el('b', { text: `BOT: ${s.positions?.Bot ? 'MỞ' : '—'} · TC: ${s.positions?.['Thủ công'] ? 'MỞ' : '—'}` })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Nhật ký Cloud' }), el('b', { text: `${s.logs?.length || 0} dòng` })]),
        el('div', { class: 'nexo-cs-kv' }, [el('span', { text: 'Cặp / Khung' }), el('b', { text: `${s.pair || 'ZECUSDT'} · ${s.frame || '15m'}` })]),
        el('div', { class: 'nexo-cs-msg', text: 'Neon là nguồn dữ liệu duy nhất. Không nhập hoặc ghi đè số dư demo từ trình duyệt.' }),
        el('button', { class: 'nexo-cs-btn', disabled: state.loading, text: 'Làm mới dữ liệu Cloud', onclick: () => pullSync(false) }),
      ])
    );
  }

  function renderSessionsCard(container) {
    if (!state.auth?.authenticated || !state.sessions.length) return;
    const list = el('div', { class: 'nexo-cs-list' });
    for (const s of state.sessions) {
      const isCurrent = s.sessionId === state.auth.sessionId;
      list.append(
        el('div', { class: 'nexo-cs-item' }, [
          el('div', {}, [
            el('div', { style: 'font-weight:600;color:#e6f2f8', text: `${s.deviceLabel}${isCurrent ? ' (thiết bị này)' : ''}` }),
            el('div', { style: 'color:#8da6b7', text: `Đăng nhập: ${fmtTime(s.lastVerifiedLoginAt)}` }),
          ]),
          el('button', {
            class: 'nexo-cs-btn danger',
            style: 'padding:3px 7px;min-height:26px;font-size:11px',
            text: 'Thu hồi',
            onclick: () => revokeSession(s.sessionId),
          }),
        ])
      );
    }
    container.append(
      el('div', { class: 'nexo-cs-card' }, [
        el('h4', {}, [el('span', { text: `Phiên đang hoạt động (${state.sessions.length})` })]),
        list,
      ])
    );
  }

  function renderLogsCard(container) {
    if (!state.auth?.authenticated || !state.logs.length) return;
    const list = el('div', { class: 'nexo-cs-list' });
    for (const l of state.logs.slice(0, 12)) {
      list.append(
        el('div', { class: 'nexo-cs-item' }, [
          el('div', {}, [
            el('div', {
              style: `font-weight:600;color:${l.level === 'good' ? '#7ef0d2' : l.level === 'bad' ? '#ffa3b0' : '#dceaf3'}`,
              text: `[${l.kind}] ${l.title}`,
            }),
            el('div', { style: 'color:#8da6b7', text: `${fmtTime(l.createdAt)}${l.detail ? ' · ' + l.detail : ''}` }),
          ]),
        ])
      );
    }
    container.append(
      el('div', { class: 'nexo-cs-card' }, [
        el('h4', {}, [el('span', { text: 'Nhật ký hệ thống server' })]),
        list,
      ])
    );
  }

  function render() {
    const locked = state.auth?.authenticated !== true;
    if (locked && ready) { ready = false; publish(); }
    document.body.dataset.nexoAuth = locked ? 'locked' : 'unlocked';
    for (const node of [document.querySelector('header'), document.querySelector('body > .layout')]) {
      if (node) node.inert = locked;
    }
    if (locked) state.open = true;
    const panel = document.getElementById('cloudSyncPanel');
    if (!panel) return;
    panel.hidden = !state.open;
    const btn = document.getElementById('cloudSyncBtn');
    if (btn) btn.setAttribute('aria-expanded', String(state.open));
    if (!state.open) return;

    const body = panel.querySelector('.nexo-cs-body');
    if (!body) return;
    body.replaceChildren();
    if (state.message) {
      body.append(el('div', { class: `nexo-cs-msg ${state.messageKind}`, text: state.message }));
    }
    renderUnifiedCluster(body);
    renderAuthSection(body);
    renderBotCard(body);
    renderSyncCard(body);
    renderSessionsCard(body);
    renderLogsCard(body);
    if (activeAuthField) {
      const restore = body.querySelector(`[data-nexo-field="${activeAuthField}"]`);
      if (restore && typeof restore.focus === 'function') {
        restore.focus();
        if (typeof restore.setSelectionRange === 'function' && activeAuthSelStart != null && activeAuthSelEnd != null) {
          try { restore.setSelectionRange(activeAuthSelStart, activeAuthSelEnd); } catch {}
        }
      }
    }
  }

  function mount() {
    injectStyles();
    const headerActions = document.querySelector('header .header-actions');
    const bell = document.getElementById('noticeBell');
    if (!headerActions) return;

    const btn = el(
      'button',
      {
        id: 'cloudSyncBtn',
        type: 'button',
        'aria-expanded': 'false',
        'aria-controls': 'cloudSyncPanel',
        onclick: () => {
          state.open = !state.open;
          render();
          if (state.open) refreshStatus();
        },
      },
      [el('span', { id: 'cloudSyncDot' }), el('span', { id: 'cloudSyncLabel', text: 'Cloud · BOT' })]
    );

    if (bell) headerActions.insertBefore(btn, bell);
    else headerActions.append(btn);

    const panel = el(
      'section',
      { id: 'cloudSyncPanel', hidden: true, 'aria-label': 'Đồng bộ Cloud & BOT V10.0.0' },
      [
        el('div', { class: 'nexo-cs-head' }, [
          el('strong', { text: 'NEXO V10.0.0 · Cloud & BOT' }),
          el('button', {
            type: 'button',
            class: 'nexo-cs-btn',
            style: 'min-height:28px;padding:3px 8px',
            text: 'Đóng',
            onclick: () => {
              state.open = false;
              render();
              btn.focus();
            },
          }),
        ]),
        el('div', { class: 'nexo-cs-body' }),
      ]
    );
    document.body.append(panel);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.open && state.auth?.authenticated) {
        state.open = false;
        render();
        btn.focus();
      }
    });

    window.NexoCloud = {
      isAuthenticated: () => state.auth?.authenticated === true,
      isReady: () => ready && !mutation && !state.loading,
      isBusy: () => mutation || state.loading,
      botAction: (action) => sendBotAction(action),
      tradeAction,
      api: (url, opts) => api(url, opts),
      getSnapshot,
      getPaperSummary: () =>
        state.sync?.state
          ? {
              base: Number(state.sync.state.base ?? 100),
              cash: Number(state.sync.state.cash ?? 100),
              locked: Boolean(state.sync.state.locked),
              targetHit: Boolean(state.sync.state.targetHit),
              pair: state.sync.state.pair || 'ZECUSDT',
              openBot: Boolean(state.sync.state.positions?.Bot),
              openManual: Boolean(state.sync.state.positions?.['Thủ công']),
              revision: Number(state.sync.revision ?? 0),
            }
          : null,
      getBotState: () => state.bot?.state || null,
      canOpenNewOrders: canOpenNewOrdersFn,
      canProtectiveExit: canProtectiveExitFn,
      recoverSync,
      refresh: () => refreshStatus(),
      open: () => {
        state.open = true;
        render();
        refreshStatus();
      },
    };

    render();
    refreshStatus();
    pollTimer = setInterval(() => {
      updateButton();
      if (state.auth?.authenticated && !mutation && !state.loading && !authSubmitting) {
        // Do not replace an auth field while TIM is typing.
        if (activeAuthField || document.activeElement?.type === 'password' || document.activeElement?.hasAttribute?.('data-nexo-field')) return;
        pullSync(true);
      }
    }, 15_000);
    if (typeof pollTimer === 'object' && typeof pollTimer?.unref === 'function') pollTimer.unref();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})();
