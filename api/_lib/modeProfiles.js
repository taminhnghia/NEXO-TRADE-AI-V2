import { defaultWorkspaceState } from './constants.js';
import { createBitgetDemoAdapter } from './bitgetAdapter.js';

const reject = (error, message, status = 409) => ({ ok: false, status, error, message });
const modeList = ['paper', 'bitget-demo'];
const flatLocal = state => state && state.positions && !Object.values(state.positions).some(Boolean)
  && Array.isArray(state.pendingCloseOrders) && state.pendingCloseOrders.length === 0;
const profile = (state, importedEventKeys) => ({ state, importedEventKeys });
export function summarizeModeControl(control, configuredMode) {
  const profiles = Object.fromEntries(modeList.map(mode => {
    const state = control.profiles?.[mode]?.state;
    return [mode, state ? { initialized: true, base: state.base, cash: state.cash, closed: state.closed, locked: Boolean(state.locked) } : { initialized: control.activeMode === mode }];
  }));
  return { supported: control.supported, activeMode: control.activeMode || configuredMode, initialized: !!control.activeMode, busy: !!control.busy, profiles };
}

export async function switchExecutionMode({ storage, targetMode, configuredMode, expectedRevision, confirm, now = Date.now(), adapter = createBitgetDemoAdapter() }) {
  if (!modeList.includes(targetMode) || confirm !== true || !Number.isInteger(expectedRevision)) {
    return reject('MODE_CONFIRMATION_REQUIRED', 'Cần chọn Paper hoặc Bitget Demo, xác nhận và đồng bộ bản mới.', 400);
  }
  const control = await storage.getModeControl();
  if (!control.supported) return reject('MODE_MIGRATION_REQUIRED', 'Chưa bật lưu hồ sơ chế độ trên Neon.', 503);
  const [snapshot, bot] = await Promise.all([storage.getModeSnapshot(), storage.getBotLock()]);
  if (snapshot.revision !== expectedRevision) return reject('REVISION_CONFLICT', 'Dữ liệu Cloud đã thay đổi. Hãy làm mới.');
  if (snapshot.activeMode === targetMode) return { ok: true, activeMode: targetMode, revision: snapshot.revision, idempotent: true };
  if (bot.state !== 'STOPPED' || bot.execId) return reject('BOT_NOT_STOPPED', 'Cần dừng BOT và chờ kết thúc nhịp hiện tại.');
  if (!flatLocal(snapshot.state) || snapshot.unresolved) return reject('LOCAL_EXPOSURE', 'Cần đóng/đối soát toàn bộ vị thế và lệnh chưa xác định trước khi chuyển chế độ.');
  if (!snapshot.activeMode && snapshot.demoHistory) return reject('LEGACY_PROVENANCE_UNKNOWN', 'Sổ cũ có lịch sử Bitget Demo; cần đối soát trước khi phân loại, không tự chuyển lịch sử.');
  // Adopting the legacy Paper ledger is a local initialization, not an exchange
  // mode exit: no accepted Demo order, unresolved order or local position exists.
  // It must remain usable even if Bitget is unfunded/offline. Never touch any
  // independently held exchange exposure. Subsequent Demo transitions still
  // require the full read-only exchange exposure check.
  const adoptingLegacyPaper = !snapshot.activeMode && targetMode === 'paper';
  if (!adoptingLegacyPaper && (configuredMode === 'bitget-demo' || targetMode === 'bitget-demo' || snapshot.activeMode === 'bitget-demo')) {
    try {
      if (!adapter.isConfigured()) return reject('DEMO_NOT_VERIFIED', 'Không thể xác minh tài khoản Bitget Demo.');
      const exposure = await adapter.checkFlatAccount();
      if (!exposure.verified || !exposure.flat) {
        return {
          ...reject(
            'DEMO_EXPOSURE_UNVERIFIED',
            exposure.messageVi || 'Chưa xác minh tài khoản Demo không có vị thế hoặc lệnh chờ trên toàn bộ hợp đồng.'
          ),
          ...(exposure.failedStep ? { failedStep: exposure.failedStep } : {}),
          ...(exposure.endpoint ? { endpoint: exposure.endpoint } : {}),
          ...(exposure.errorCode ? { detailCode: exposure.errorCode } : {}),
          ...(Number.isFinite(exposure.positions) ? { positions: exposure.positions } : {}),
          ...(Number.isFinite(exposure.orders) ? { orders: exposure.orders } : {}),
          ...(Number.isFinite(exposure.pendingPlans) ? { pendingPlans: exposure.pendingPlans } : {}),
        };
      }
    } catch (err) {
      const code = String(err?.code || 'EXCHANGE_CHECK_FAILED').replace(/[^A-Z0-9_-]/gi, '').slice(0, 40) || 'EXCHANGE_CHECK_FAILED';
      return {
        ...reject('DEMO_EXPOSURE_UNVERIFIED', `Không kiểm tra được toàn bộ vị thế/lệnh chờ Bitget Demo (mã ${code}).`),
        detailCode: code,
      };
    }
  }
  // No accepted Demo order exists in the durable ledger, so the original Cloud ledger stays Paper.
  const source = snapshot.activeMode || 'paper';
  const profiles = { ...snapshot.profiles, [source]: profile(snapshot.state, snapshot.importedEventKeys) };
  let next = profiles[targetMode];
  if (targetMode === 'bitget-demo') {
    try {
      const balance = await adapter.getBalance();
      const available = balance?.available;
      if (balance?.mode !== 'bitget-demo' || !Number.isFinite(available) || available < 10 || available > 1_000_000) {
        return reject('DEMO_BALANCE_UNAVAILABLE', 'Số dư Demo khả dụng chưa đủ điều kiện khởi tạo sổ (tối thiểu 10 USDT).');
      }
      if (!next) {
        const state = defaultWorkspaceState(now);
        state.base = available; state.cash = available; state.pair = 'BTCUSDT'; state.strategy.pair = 'BTCUSDT';
        next = profile(state, []);
      }
    } catch { return reject('DEMO_BALANCE_UNAVAILABLE', 'Chưa xác minh được số dư trên Bitget Demo.'); }
  }
  if (!next || !flatLocal(next.state)) return reject('TARGET_PROFILE_UNVERIFIED', 'Hồ sơ đích chưa sẵn sàng.');
  const state = structuredClone(next.state);
  // Never clear protection by switching profiles.
  state.locked = Boolean(state.locked || snapshot.state.locked);
  delete profiles[targetMode];
  const result = await storage.commitModeProfile({ targetMode, profiles, state, importedEventKeys: next.importedEventKeys, expectedRevision, now });
  return result.ok ? { ok: true, activeMode: targetMode, revision: result.revision, paperOnly: true, liveTradingEnabled: false } : reject('MODE_SWITCH_CONFLICT', 'Dữ liệu đã thay đổi. Hãy đồng bộ lại.');
}
