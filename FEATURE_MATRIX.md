# NEXO V5.9.2.1 – Feature Matrix (Premium Interactive Trading Terminal)

> **Nguyên tắc nghiệm thu**: Chỉ đánh dấu **ĐẠT** khi đã có mã nguồn thực tế và bằng chứng kiểm thử chạy thật. Mọi giới hạn môi trường (không có trình duyệt headless, không có `.git`/GitHub token, không có `DATABASE_URL` Neon thật) được ghi trung thực là **CHƯA NGHIỆM THU / BLOCKER**.
>
> **An toàn**: `PAPER_ONLY = true` · `LIVE_TRADING_ENABLED = false` · Chiến lược BOT V5.9.2 **giữ nguyên 100%** · `V5.9.3 Adaptive Risk & Hedging` giữ tách biệt (Smart Hedging mặc định **OFF**).

## A. Interactive Chart

| Yêu cầu | Mã nguồn / Hàm | Bằng chứng kiểm thử | Trạng thái |
| --- | --- | --- | --- |
| Giá và `%` tại mọi vị trí con trỏ (kể cả vùng trống tương lai) | `public/chart-trading.js` (`computeCrosshairMetrics`, `paintCrosshair`, rAF `pointermove`) | `scripts/test-v593-guardian.mjs` mục `7b` PASS | **ĐẠT (logic)** |
| OHLC, Volume, thời gian, `%` tại cây nến được chọn | `public/candle-inspector.js` + `public/futures.js` (`updateInspector`) | `scripts/test-candle-inspector.mjs` PASS | **ĐẠT** |
| Đếm ngược thời gian đóng nến bên dưới giá hiện tại | `public/chart-trading.js` (`candleCloseMs`, `formatCountdown`, `updateCountdownOnly` — 1s text-only, vàng ≤ 10s) | `scripts/test-v593-guardian.mjs` PASS | **ĐẠT (logic)** |
| Kéo ngang, dọc, zoom, khoảng trống bên phải & lưu bố cục | `public/chart-layout.js` (`range`, `futureSpace`, `normalize`, `nexo-chart-layout-v1`) + `public/index.html` (`#futureSpaceSelect`) | `scripts/test-chart-layout.mjs` + `scripts/test-v5921-terminal.mjs` mục `3` PASS | **ĐẠT** |

## B. Interactive Position

| Yêu cầu | Mã nguồn / Hàm | Bằng chứng kiểm thử | Trạng thái |
| --- | --- | --- | --- |
| `ENTRY`, `TP`, `SL`, P/L USDT & ROE trực tiếp trên biểu đồ | `public/chart-trading.js` (`render`) + `public/futures.js` (`window.NexoChartBridge`) | `scripts/test-v593-guardian.mjs` + `scripts/test-v5921-terminal.mjs` PASS | **ĐẠT (logic)** |
| Kéo thả `TP`/`SL` có xác nhận & kiểm tra rủi ro | `public/chart-trading.js` (`startDrag`, `showConfirm`) + `api/sync.js` (`adjust-protection`) | `scripts/test-manual-protection.mjs` + `scripts/test-v593-guardian.mjs` PASS | **ĐẠT** |
| Đặt lệnh tại mức giá được chọn | `public/chart-trading.js` (`Shift+Click` / *Đặt lệnh giá* `renderQuickOrder`) + `api/sync.js` (`place-chart-order`) | `scripts/test-v593-guardian.mjs` PASS | **ĐẠT** |
| Đóng toàn bộ (`100%`) hoặc một phần (`50%`) | `public/chart-trading.js` (hover/tap actions) + `api/sync.js` (`partial-close`) | `scripts/test-v593-guardian.mjs` PASS | **ĐẠT** |
| Phân biệt lệnh `BOT`, `THỦ CÔNG`, `HEDGE` | `public/chart-trading.js` (`srcClass`, `srcLabel`: `BOT` / `THỦ CÔNG` / `HEDGE`) | Kiểm tra trực tiếp trong `public/chart-trading.js` | **ĐẠT (logic)** |
| Đồng bộ trạng thái qua Neon | `public/cloud-sync.js` (`nexo-chart-trade` listener) + `api/sync.js` (giữ schema additive) | Kiểm thử API mock PASS; **DB Neon thật chưa cấu hình trong container** | **MỘT PHẦN (cần DB thật)** |

## C. Market Order Flow (Dữ liệu thật Bitget V3)

| Yêu cầu | Mã nguồn / Hàm | Bằng chứng kiểm thử | Trạng thái |
| --- | --- | --- | --- |
| Order Book theo mức giá | `api/_lib/market.js` (`fetchOrderFlowSnapshot`) + `api/bot.js` (`GET ?action=orderflow`) + `public/orderflow.js` | Live curl `GET /api/bot?action=orderflow&symbol=ZECUSDT` (chạy thật với Bitget V3) + `scripts/test-v5921-terminal.mjs` mục `4` | **ĐẠT** |
| Buy/Sell Ratio của lệnh chờ | `public/orderflow.js` (`analyzeOrderBook`: `buyRatio`, `sellRatio`, `imbalance`) | `scripts/test-v5921-terminal.mjs` mục `4` PASS | **ĐẠT** |
| Buy/Sell Volume từ giao dịch đã khớp (`fills`) | `public/orderflow.js` (`analyzeFills`: `buyVol`, `sellVol`, `tradeCount`) | `scripts/test-v5921-terminal.mjs` mục `4` PASS | **ĐẠT** |
| Volume Delta & Cumulative Volume Delta (CVD) | `public/orderflow.js` (`analyzeFills`, `mergeCvdTracker` chống đếm trùng) | `scripts/test-v5921-terminal.mjs` mục `4` PASS | **ĐẠT** |
| Vùng tập trung thanh khoản quan sát được | `public/orderflow.js` (`liquidityClusters`, `≥ 1.8× TB`, gắn nhãn `OBSERVED`) | `scripts/test-v5921-terminal.mjs` mục `4` PASS | **ĐẠT** |
| Timestamp & trạng thái kết nối | `public/orderflow.js` (`TRỰC TIẾP · BITGET V3` / `TRỄ DỮ LIỆU` / `MẤT KẾT NỐI` + giờ ICT) | Kiểm tra code + live curl JSON `orderbookTs`/`fetchedAt` | **ĐẠT** |
| Phân biệt thanh khoản quan sát được vs ước tính | Gắn thẻ `Quan sát được` / `Fills thật` & ghi rõ không giả lập heatmap ẩn | Kiểm tra code `public/orderflow.js` | **ĐẠT** |
| Không tạo số liệu giả khi nguồn lỗi | `api/bot.js` trả `503 MARKET_DATA_UNAVAILABLE`, `observed: false` | `scripts/test-v5921-terminal.mjs` mục `5` PASS | **ĐẠT** |

## D. Premium UI/UX & Price Axis Optimization

| Yêu cầu | Mã nguồn / Hàm | Bằng chứng kiểm thử | Trạng thái |
| --- | --- | --- | --- |
| Loại bỏ khoảng trống dư thừa & tự tính chiều rộng trục giá theo chữ số thực tế | `public/chart-layout.js` (`computeAxisWidth`) + `public/futures.js` (`measureText` trên giá/vị thế/countdown/chỉ báo) | `scripts/test-v5921-terminal.mjs` mục `1` PASS (không còn hardcode `72px`/`70px`) | **ĐẠT (logic/math)** |
| Căn phải toàn bộ giá trị, chừa lề an toàn `4–6px` | `paddingRight: 5px` ở `futures.js` (`axisText`), `chart-trading.js` (`.nexo-ct-pill`, `.nexo-ct-countdown`, `.nexo-ch-pill`) | `scripts/test-v5921-terminal.mjs` mục `1` PASS | **ĐẠT (logic/math)** |
| Đồng nhất trục phải giữa nến, RSI, MFI, MACD và Volume | Biến `currentAxisWidth` + `--nexo-axis-w` dùng chung 5 canvas + đường dọc ngăn trục `w + 0.5` | `scripts/test-v5921-terminal.mjs` mục `1` PASS | **ĐẠT (logic/math)** |
| Thu gọn khoảng cách giữa các khung chỉ báo | `public/index.html` (`.chart-panels` `gap: 3px`, `.pane-header` `21px`, `.pane-resize` `5px`, `padding: 2px`) | Kiểm tra CSS `public/index.html` | **ĐẠT** |
| Nhãn `ENTRY`, `TP`, `SL`, giá hiện tại & đếm ngược không chồng nhau | `public/chart-layout.js` (`resolveAxisPills`) + `public/chart-trading.js` (`render`) | `scripts/test-v5921-terminal.mjs` mục `2` PASS | **ĐẠT (logic/math)** |
| Khoảng trống tương lai điều chỉnh độc lập bên trong vùng biểu đồ | `public/chart-layout.js` (`futureSpace`) + `#futureSpaceSelect` (`0 / 6 / 12 / 20` nến) | `scripts/test-v5921-terminal.mjs` mục `3` PASS | **ĐẠT** |
| Công cụ phụ mở rộng khi cần (`Order Flow` drawer) | `public/index.html` (`#orderFlowToggle`, `#orderFlowDrawer`) + `public/orderflow.js` (chỉ poll khi mở) | Kiểm tra code + live endpoint | **ĐẠT** |
| **Ảnh chụp giao diện thực tế đa kích thước màn hình** | — | Container không có Chromium / Playwright (`which chromium google-chrome playwright` trống) | **CHƯA NGHIỆM THU (BLOCKER)** |

## E. Integration & Safety

| Yêu cầu | Bằng chứng | Trạng thái |
| --- | --- | --- |
| Giữ nguyên Autonomous BOT V5.9.2 & chiến lược đang chạy | `scripts/test-v5921-terminal.mjs` mục `6` xác nhận `runTick` không gọi `adaptive-risk.js` | **ĐẠT** |
| Giữ đúng 4 Vercel serverless functions (`auth`, `bot`, `db-health`, `sync`) | `scripts/test-v5921-terminal.mjs` mục `5` PASS (`orderflow` gắn qua `GET /api/bot?action=orderflow`) | **ĐẠT** |
| V5.9.3 Adaptive Risk & Hedging giữ tách biệt | `ENABLE_SMART_HEDGE_DEFAULT = false`, chỉ chạy advisory overlay | **ĐẠT** |
| Paper Trading ON, Live Trading OFF, không phát sinh chi phí | `PAPER_ONLY = true`, `LIVE_TRADING_ENABLED = false`, chỉ giữ `@neondatabase/serverless` | **ĐẠT** |
| Kiểm thử toàn bộ chức năng cũ và mới | `npm test` (17/17 bộ) + `compile_applet` + `lint_applet` | **ĐẠT (xem kết quả phiên)** |
| Đồng bộ GitHub `NEXO-TRADE-AI-V2` (commit `12bfe62d`) | Container không có `.git` và không có GitHub token | **BLOCKER (cần nhấn nút GitHub)** |
| Giữ nguyên Neon, dữ liệu thật & tên miền `nexotradeai.vercel.app` | Không sửa migration, không reset DB, không deploy Production | **ĐẠT** |

## F. Advanced Position Close – Đóng lệnh linh hoạt

| Yêu cầu | Mã nguồn / Hàm | Bằng chứng kiểm thử | Trạng thái |
| --- | --- | --- | --- |
| Đóng toàn bộ / từng phần theo tỷ lệ (`25% / 50% / 75% / 100%`) & khối lượng tùy chỉnh | `public/position-close.js` (`previewClose`) + `public/futures.js` (`closePositionAdvanced`) + `api/sync.js` (`partial-close`) | `scripts/test-advanced-close.mjs` PASS | **ĐẠT** |
| Hỗ trợ đóng **Market** và **Limit (Reduce-Only)**, hủy lệnh Limit chờ khớp | `public/position-close.js` (`shouldTriggerLimitClose`) + `public/futures.js` (`process`, `cancelLimitClose`) + `api/sync.js` (`limit-close`, `cancel-limit-close`) | `scripts/test-advanced-close.mjs` PASS | **ĐẠT** |
| Thao tác trên cả **biểu đồ** (`50%` / `Đóng`) và **danh sách vị thế** (`#fClose`, `#fCloseBot`, `#fCloseAll`) | `public/chart-trading.js` + `public/futures.js` mở chung 1 hộp thoại `NexoPositionClose` (thu gọn mặc định) | Kiểm tra mã nguồn + `scripts/test-advanced-close.mjs` PASS | **ĐẠT (logic)** |
| Đóng theo nhóm: `LONG`, `SHORT`, `PROFIT` (đang lời sau phí), `LOSS` (đang lỗ sau phí), `ALL` | `public/position-close.js` (`filterGroupPositions`, `previewGroupClose`) + `api/sync.js` (`batch-close`) | `scripts/test-advanced-close.mjs` PASS | **ĐẠT** |
| Xem trước trước khi xác nhận: **P/L ròng**, **phí**, **ký quỹ giải phóng**, **khối lượng còn lại** | `public/position-close.js` (`updatePreviewOnly`, `#nexoPcPreview`) | `scripts/test-advanced-close.mjs` PASS | **ĐẠT** |
| Sau khi đóng một phần: tự giữ/cập nhật `TP/SL`, `protectedQty`, `P/L`, số dư, thu nhỏ lệnh Limit chờ | `public/futures.js` (`exit`, `syncPendingAfterClose`) + `api/sync.js` (`applyReduceOnlyClose`) + `api/_lib/constants.js` | `scripts/test-advanced-close.mjs` PASS | **ĐẠT** |
| **Reduce-Only**, chống đóng trùng (`closeId` idempotency), cho phép đóng ngay cả sau 48h | `api/sync.js` (từ chối `reduceOnly: false`, kẹp `qty <= pos.qty`, `processedCloseIds`, `allowExpired: true`) | `scripts/test-advanced-close.mjs` PASS | **ĐẠT** |
| Đồng bộ trạng thái đóng lệnh lên Neon | `public/cloud-sync.js` (`limit-close`, `cancel-limit-close`, `batch-close`, `partial-close`) | API mock PASS; **cần `DATABASE_URL` Neon thật để kiểm chứng DB** | **MỘT PHẦN (cần DB thật)** |
| Đảo chiều (Reversal) & Hedging | Thuộc **V5.9.3**, chưa kích hoạt (`Smart Hedging OFF`) | Không có nút đảo chiều / hedge trong `position-close.js` | **CHỜ DUYỆT V5.9.3** |

