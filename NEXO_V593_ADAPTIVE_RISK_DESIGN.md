# Thiết kế Kiến trúc NEXO Trade AI V5.9.3 – Adaptive Risk & Hedging Engine

> **Trạng thái**: **TÀI LIỆU THIẾT KẾ (CHƯA KÍCH HOẠT)**
> V5.9.2 **không** thay đổi chiến lược V5.8.4 đang vận hành. Toàn bộ hạng mục dưới đây chỉ được triển khai sau khi V5.9.2 nghiệm thu ổn định và backtest V5.9.3 vượt ngưỡng chấp nhận.

## 1. Mục tiêu thiết kế

- Bảo vệ lợi nhuận linh hoạt theo biến động thị trường thực tế thay vì chỉ dùng ngưỡng % cố định.
- Quản lý vị thế hai chiều (hedge có kiểm soát) trong phạm vi vốn & ký quỹ an toàn.
- Duy trì **Hard Stop Loss bắt buộc** cho mọi vị thế mở — không bao giờ tắt SL để "gồng lỗ".
- Phân biệt minh bạch 3 loại điểm dừng trên nhật ký & biểu đồ: **Dừng lỗ (Loss Stop)**, **Hòa vốn (Break-Even Stop)** và **Dừng bảo vệ lợi nhuận (Profit-Lock Stop)**.
- Vẫn tuân thủ tuyệt đối: `PAPER_ONLY = true`, `LIVE_TRADING_ENABLED = false`, không tự tăng đòn bẩy.

## 2. Các module dự kiến (`public/adaptive-risk.js` — dùng chung cho browser & Node)

### 2.1 ATR-based Volatility Management
- Tính `ATR(14)` trên **nến đã đóng** (`isValidClosedBars` bắt buộc).
- Chuẩn hóa biến động: `atrPct = ATR(14) / close`.
- Phân vùng chế độ thị trường (`regime`):
  - `LOW_VOL`: `atrPct < 0.004`
  - `NORMAL_VOL`: `0.004 <= atrPct <= 0.012`
  - `HIGH_VOL`: `atrPct > 0.012`
- Điều chỉnh biên khoảng cách stop và khối lượng vị thế theo biến động (tăng biến động → giảm kích thước lệnh để giữ **cùng mức rủi ro USDT tối đa**; tuyệt đối không tăng đòn bẩy).

### 2.2 Adaptive Trailing Stop & Phân loại Stop
- State machine cho `stopType` trên mỗi vị thế:
  1. `HARD_SL` (mặc định khi vào lệnh — bắt buộc, tính cả phí mở/đóng và trượt giá ước tính).
  2. `BREAK_EVEN` (kích hoạt khi lãi ròng ≥ `1.0R` sau khi trừ phí khứ hồi + buffer trượt giá; không được nới ngược xuống).
  3. `PROFIT_LOCK` (kích hoạt sau TP1 hoặc khi `peakROE` vượt ngưỡng; dời theo `best ± k * ATR` với `k` nén dần khi biến động cao hoặc đảo chiều động lượng).
- Bất biến: stop mới luôn chỉ di chuyển **một chiều có lợi** (`LONG: nextStop >= stop`, `SHORT: nextStop <= stop`).

### 2.3 Partial Close Engine
- Chốt từng phần theo R-multiple hoặc ATR milestone thay vì tỷ lệ cố định duy nhất:
  - Giai đoạn 1 (`+1.0R`): đóng `25%–30%`, chuyển `stopType → BREAK_EVEN`.
  - Giai đoạn 2 (`+1.8R`): đóng `25%–30%`, chuyển `stopType → PROFIT_LOCK`.
  - Phần còn lại (`40%–50%`): chạy Adaptive Trailing theo ATR.
- Kiểm tra lot tối thiểu & phí sau mỗi lần đóng một phần để tránh lệnh bụi.

### 2.4 Smart Hedging & Dynamic Unhedging (tắt mặc định, flag `ENABLE_SMART_HEDGE = false`)
- **Điều kiện kích hoạt Hedge** (chỉ mở hedge *ngược chiều* khi đã có vị thế chính):
  - Biến động tăng đột biến (`HIGH_VOL`) + tín hiệu nến đóng đảo chiều rõ ràng + vị thế chính chưa chạm `HARD_SL`.
  - Ký quỹ hedge ≤ `50%` notional vị thế chính (không tạo net flip vượt rủi ro).
  - **Tổng rủi ro hợp nhất** (vị thế chính + hedge + phí 2 đầu + funding ước tính) vẫn ≤ ngân sách rủi ro phiên (`risk%`).
- **Dynamic Unhedging**:
  - Đóng chân hedge khi cấu trúc xu hướng ban đầu phục hồi (Supertrend + close xác nhận) hoặc khi một chân đạt ngưỡng khóa lợi nhuận.
  - Nếu cả hai chân gặp điều kiện khóa bảo vệ vốn → đóng toàn bộ theo thứ tự ưu tiên giảm ký quỹ nhanh nhất.
- **Không** dùng hedge để lách Hard Stop Loss hay trì hoãn ghi nhận lỗ vượt hạn mức.

### 2.5 Quản lý tổng vị thế & ký quỹ hợp nhất
- Theo dõi 4 chỉ số theo thời gian thực trên server & UI:
  - `grossNotional = Σ |qty * mark|`
  - `netNotional = Σ side * qty * mark`
  - `totalReservedMargin` (Isolated) + `crossPoolEquity` (Cross)
  - `projectedWorstCaseLoss` (tính từ tất cả `HARD_SL` đang đặt + phí + slippage + funding ước tính).
- Từ chối mở thêm bất kỳ lệnh nào nếu `totalReservedMargin > freeEquity` hoặc `projectedWorstCaseLoss > remainingRiskBudget`.

## 3. Kế hoạch Backtesting & Nghiệm thu V5.9.3

- Mở rộng `scripts/test-edge-research.mjs` (hoặc tạo `scripts/backtest-v593.mjs`) chạy **so sánh đối chứng trực tiếp** trên cùng tập dữ liệu lịch sử theo thứ tự thời gian (in-sample / out-of-sample tách biệt):
  - **Baseline**: Chiến lược V5.8.4/V5.9.2 hiện tại.
  - **Candidate**: V5.9.3 (bật từng thành phần độc lập: ATR SL/Trailing → Partial Close → Smart Hedge).
- Mô hình chi phí bắt buộc:
  - Phí taker mở & đóng thực tế (mặc định `0.06%`/lượt hoặc cấu hình).
  - Trượt giá bảo thủ (slippage `1–3 bps` mỗi lượt; cao hơn khi `HIGH_VOL`).
  - **Funding rate** tích lũy mỗi 8 giờ (long/short đối ứng).
  - Xử lý nến mơ hồ theo nguyên tắc **stop-first conservative** (nếu trong cùng cây nến chạm cả SL và TP thì giả định chạm SL trước).
- Chỉ số bắt buộc báo cáo: Net PnL sau phí/funding/slippage, Max Drawdown, Profit Factor, Sharpe/Sortino, Win Rate, Avg R-multiple, Exposure Time, số lần kích hoạt từng `stopType` (`HARD_SL` / `BREAK_EVEN` / `PROFIT_LOCK`).

## 4. Lộ trình triển khai an toàn

1. Viết `public/adaptive-risk.js` thuần hàm (không side-effect, dùng chung browser/Node).
2. Thêm unit test cho ATR, `stopType` monotonicity, partial close lot guard và hedge margin cap.
3. Chạy backtest đối chứng (ít nhất 3 cặp: BTC, ETH, ZEC trên khung `15m` & `1H`).
4. Chỉ tích hợp vào `botEngine.js` sau feature flag mặc định **OFF** và thử nghiệm paper-trading trên Preview tối thiểu 14 ngày trước khi xem xét bật mặc định.
