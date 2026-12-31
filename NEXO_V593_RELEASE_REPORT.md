# NEXO Trade AI V5.9.3 – Release Report (AI Trading, Position Guardian & Interactive Chart Trading)

- **Phiên bản**: `5.9.3` (xây dựng tiếp trên nền V5.9.2 / V5.8.4, giữ nguyên `package-lock.json` chỉ gồm `@neondatabase/serverless@1.2.2`)
- **Repository phát triển**: `https://github.com/taminhnghia/NEXO-TRADE-AI-V2`
- **Repository chính thức**: `https://github.com/taminhnghia/NEXOTradeAI` (chỉ tích hợp sau nghiệm thu)
- **An toàn giao dịch**: `PAPER_ONLY = true` · `LIVE_TRADING_ENABLED = false` · `ENABLE_SMART_HEDGE_DEFAULT = false` (**Smart Hedging mặc định OFF**)

## 1. Module mới & thay đổi chính

| File | Vai trò |
| --- | --- |
| `public/adaptive-risk.js` | Engine định lượng dùng chung browser/Node: Smart Entry đa khung (EMA89/200, RSI, MFI, MACD, Volume, ATR14, Supertrend, S/R, Fibonacci, anti-chase, anti-reentry, R:R ròng sau phí), Adaptive Stop đơn điệu (không nới SL), Smart Exit (TP từng phần, Break-even sau phí, Trailing ATR, Hard Stop), Smart Hedging evaluator (3 phương án, mặc định OFF), Capital Guard (ngày/drawdown/streak/notional), AI Position Guardian (`manual` / `advisory` / `auto`). |
| `public/chart-trading.js` | Overlay **Interactive Chart Trading, Candle Countdown & Smart Crosshair**: đường `ENTRY` xanh dương + P/L USDT/% ROE thời gian thực, đường `TP` xanh lá & `SL` đỏ kéo thả trực tiếp có xem trước lời/lỗ và hộp xác nhận, nút đóng `50%` / `Đóng` chỉ hiện khi hover/tap, `Shift+Click` hoặc nút *Đặt lệnh giá* mở lệnh nhanh, popover AI Position Guardian, đồng hồ đếm ngược đóng nến TradingView-style cho `1m/5m/15m/30m/1H/4H/1D/1W` (đồng bộ `serverNow`, vàng khi ≤ 10 giây, cập nhật text 1s không vẽ lại canvas), và **Smart Crosshair** hiển thị giá ở mọi vị trí (kể cả vùng trống tương lai), % so với giá thị trường, phân biệt rõ % biến động giá với % ROE ký quỹ + P/L USDT ròng sau phí, xanh/đỏ, rAF-throttled và chọn nhanh đặt ENTRY/TP/SL có xác nhận. |
| `public/futures.js` | Xuất `window.NexoChartBridge` ở cuối `draw()` để mọi đường giao dịch và nhãn giá bám chính xác trục khi zoom/pan/resize/đổi khung và đồng bộ sự kiện `nexo-chart-trade`. |
| `public/cloud-sync.js` | Đồng bộ độ lệch giờ server (`window.NexoServerClockOffset`) cho Candle Countdown và gửi sự kiện `adjust-protection`, `partial-close`, `place-chart-order` lên `/api/sync/*` khi đã đăng nhập. |
| `api/_lib/constants.js` | Nâng `APP_VERSION = '5.9.3'`, giữ thêm `stopType`, `initialRiskPct`, `reason`, `guardian` (`mode`, `hedgeEnabled: false`), và hỗ trợ slot `positions.Hedge` tùy chọn trong sanitizer. |
| `api/_lib/botEngine.js` | Nạp `fibonacci.js` và `adaptive-risk.js` vào VM dùng chung server/browser. |
| `api/sync.js` | Bổ sung 4 action xác thực server: `guardian-settings`, `adjust-protection` (cấm nới SL sau 48h & chặn vượt giới hạn bảo vệ vốn), `partial-close`, `place-chart-order` (giữ nguyên đúng 4 Vercel serverless functions). |
| `public/index.html` | Nạp `adaptive-risk.js?v=5.9.3` & `chart-trading.js?v=5.9.3`, cập nhật cache-buster `futures.js?v=5.9.3` & `cloud-sync.js?v=5.9.3`. |
| `public/whitepaper.md` | Bổ sung Mục 8 mô tả nghiên cứu V5.9.3, giữ nguyên toàn bộ Mục 1–7 gốc. |
| `scripts/test-v593-guardian.mjs` | Kiểm thử toàn diện Smart Entry, Adaptive Stop, Smart Exit, Hedging OFF, Capital Guard, Candle Countdown, các action `/api/sync/*` và quy tắc 48h. |
| `scripts/backtest-v593.mjs` | Backtest đối chứng V5.9.2 vs V5.9.3 trên dữ liệu nến thật Bitget (không look-ahead, stop-first conservative, phí + trượt giá + funding 8h). |

## 2. Kết quả Backtest thực tế (`ZECUSDT` 15m — Bitget Public API)

- **Nguồn dữ liệu**: `https://api.bitget.com/api/v2/mix/market/candles` (chỉ nến đã đóng)
- **Khoảng dữ liệu**: `2026-12-19T00:30:00.000Z` → `2026-12-31T12:00:00.000Z` (**1.199 nến 15m**)
- **Giả định bảo thủ**: Vốn 100 USDT, ký quỹ 10 USDT, đòn bẩy 5×, phí taker 0,06%/chiều, trượt giá 0,02%/chiều, funding 0,01%/8h, vào ở giá mở nến kế tiếp, xử lý mơ hồ **stop-first**.

| Chỉ số | V5.9.2 (Baseline) | V5.9.3 (Adaptive Risk & Smart Entry) | Thay đổi |
| --- | ---: | ---: | ---: |
| Số giao dịch | 94 | 34 | **-63,8%** |
| Tỷ lệ thắng (Win Rate) | 32,98% | 58,82% | **+25,84 điểm %** |
| Lợi nhuận ròng (USDT) | -10,54 | -0,09 | **+10,45 USDT** |
| Profit Factor | 0,40 | 0,94 | **+0,54** |
| Max Drawdown | 12,04% | 5,99% | **-6,05 điểm %** |
| Tổng phí (USDT) | 5,64 | 2,09 | **-62,9%** |
| Tổng funding (USDT) | 0,04 | 0,02 | **-38,7%** |
| Số lần dừng lỗ | 63 | 14 | **-77,8%** |
| Vị thế mở cuối kỳ | Không | Có (1) | — |

> **Ghi chú trung thực về `ZECUSDT LONG #10, #11, #12 ngày 31/12/2026`**: Container không có `DATABASE_URL` kết nối tới Neon production của bạn nên **chưa thể tải và tái hiện chính xác 3 giao dịch riêng tư đó**; hệ thống tuyệt đối không giả lập dữ liệu giao dịch cá nhân. V5.9.3 trên mẫu 12 ngày giảm mạnh over-trading, drawdown và phí, tuy nhiên Profit Factor mới đạt `0,94` (< `1,0`) nên **Smart Hedging vẫn giữ OFF** và cần backtest thêm nhiều cặp/thời kỳ trước khi bật `auto` mặc định.

## 3. Kết quả kiểm thử thực tế

- **`npm test`**: **15/15** bộ kiểm thử PASS (11 bộ gốc V5.8.4 + `test-v590-unified.mjs` + `test-v592-hardening.mjs` + `test-v592-migration.mjs` + `test-v593-guardian.mjs`).
- **`npm run backtest:v593`**: Chạy trực tiếp trên 1.199 nến thật Bitget thành công.
- **Bảo mật & dependency**: Không thêm dependency mới (chỉ `@neondatabase/serverless@1.2.2`), không có `innerHTML` trong `adaptive-risk.js`, `chart-trading.js`, `cloud-sync.js`.

## 4. Blocker còn tồn tại

1. **Git / GitHub**: Workspace AI Studio không có `.git` và không có GitHub token để tự commit/push lên `NEXO-TRADE-AI-V2`. Vui lòng dùng nút **GitHub** trên giao diện để đồng bộ.
2. **Dữ liệu Neon production**: Chưa thể tái hiện giao dịch riêng tư `#10, #11, #12` hoặc chạy migration `003` trực tiếp trên DB thật từ container này.
3. **Vercel Preview / Production**: Chưa có Vercel CLI token; cần nghiệm thu V5.9.3 trên Preview trước khi tích hợp vào `NEXOTradeAI` chính thức.
