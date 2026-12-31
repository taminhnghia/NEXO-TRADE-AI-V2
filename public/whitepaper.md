# TIM Trading Strategy — NEXO Trade AI V4.0
Ngày 31/12/2026 | Whitepaper nghiên cứu V1.0 | Không phải chiến lược đã chứng minh hiệu quả.

## 1. Mục tiêu và ràng buộc
Futures USDT-M, ký quỹ riêng (Isolated), đòn bẩy mặc định 30× trong mô phỏng. Mục tiêu ròng 5–10% vốn đầu ngày là giả thuyết nghiên cứu, không phải lợi nhuận tối thiểu bảo đảm. 10–30 chu kỳ/ngày là phạm vi mong muốn nếu có cơ hội, không phải chỉ tiêu bắt buộc. Không Martingale, không gồng lỗ, không tự bù ký quỹ.

## 2. Vốn và khối lượng
Vốn nhỏ 10–20% ký quỹ; khi lớn 2–5% hoặc 5–10%, ngưỡng vốn chưa xác định. Vốn thử nghiệm 100 USDT, ký quỹ 10 USDT, tổng vị thế tối đa 300 USDT tại 30×. Tự động vào 40/30/30 khi thuận hướng; thủ công một đợt với ký quỹ và đòn bẩy chọn riêng trên phiếu lệnh. Phí tính trên giá trị khớp. Kiểm tra khả năng chi trả ký quỹ/phí và lỗ ước tính ở SL, không bảo đảm điểm thoát trong biến động mạnh. Vốn gốc chỉ tách khỏi rủi ro futures khi thực sự được đưa ra khỏi tài khoản tương ứng.

## 3. Điểm vào
EMA5/EMA20 và RSI6 trên nến Bitget đã đóng. Một vị thế tại một thời điểm; không vào mới khi dữ liệu thiếu/quá hạn. Khớp mua theo ask và bán theo bid. Người dùng có thể dừng mở tự động hoặc mở LONG/SHORT thủ công trong chế độ tiền ảo.

## 4. Thoát
Ưu tiên SL và ngưỡng thanh lý giả định. TP sớm từ ROE 12% khi tín hiệu nến mới đổi hoặc suy yếu; nếu vị thế từng đạt ROE 15%, sau đó âm và hồi đến 5%, đóng phần còn lại nếu SL chưa đóng. TP theo % giá 3 đợt 30/30/25, giữ 15% trailing. ROE trên phần ký quỹ còn lại trước phí; P/L nhật ký ròng phí. Mục tiêu ROE 20–35% và thao tác chốt 12–19% là hành vi TIM cần nghiên cứu. Thời hạn tối đa tùy chọn, mặc định tắt vì chưa thống nhất. Không trì hoãn SL để đợi hồi.

## 5. Giới hạn phiên
Mục tiêu mặc định 5% và giới hạn lỗ 2% là cấu hình thử nghiệm, không cam kết. Tạm khóa mở lệnh mới khi đạt mục tiêu ròng hoặc lỗ phiên. Phiên mới do người dùng thao tác; chưa tự đặt lại vào nửa đêm. Khi bot tắt, vị thế ảo vẫn được quản lý nếu có báo giá và trang mở; mất kết nối dừng mở lệnh, không thể bảo đảm khớp đúng SL/TP.

## 6. Nhật ký, nghiên cứu
Từng lần vào/ra, nguồn Bot/thủ công, timestamp, cặp, chiều, giá, số lượng, phí, P/L và mã chu kỳ; lưu cục bộ, CSV. Cần kiểm định ngoài mẫu theo quy tắc V4, chi phí, funding, spread, độ sâu, drawdown, thanh lý, tỷ lệ thắng, tỷ lệ lời/lỗ. Backtest UI hiện là phiên bản quy tắc V3, không suy diễn kết quả sang V4. Không cam kết lợi nhuận.

## 7. Phân tách tiền thật
Chỉ tiền ảo theo giá Futures thật. Backend đọc tài khoản là bước chưa thực hiện; cần API chỉ đọc, secret ở runtime máy chủ, xác định loại tài khoản Classic/UTA, không gửi secret qua chat. Không được cấp quyền rút/chuyển; kết nối và kiểm thử tài khoản thật phải riêng biệt. Không có worker 24/7 hoặc cơ chế đặt lệnh tiền thật ở bản này.

## 8. Bổ sung nghiên cứu V5.9.3 – AI Trading, Position Guardian & Interactive Chart Trading
- **Phạm vi**: Paper Trading ON / Live Trading **OFF** (`PAPER_ONLY = true`, `LIVE_TRADING_ENABLED = false`). Không dùng AI/LLM bên ngoài; toàn bộ logic là quy tắc định lượng minh bạch, xác định (deterministic) trong `public/adaptive-risk.js`, dùng chung cho cả trình duyệt và Node server.
- **Smart Entry**: Đồng thuận đa khung (`base` + khung tổng hợp `4×`), kết hợp EMA89, EMA200, RSI, MFI, MACD, Volume, ATR14, Supertrend, vùng hỗ trợ/kháng cự và Golden Pocket Fibonacci. Có bộ lọc chống mua/bán đuổi, chống tái vào lệnh liên tục và kiểm tra tỷ lệ lợi nhuận/rủi ro ròng sau phí & trượt giá (`minRR = 1.4`); trả về `HOLD` khi thị trường đi ngang hoặc chưa đủ điều kiện.
- **Adaptive Stop & Smart Exit**: Phân biệt rõ `HARD STOP`, `BREAK-EVEN STOP` (bù phí khứ hồi + buffer trượt giá) và `TRAILING STOP` theo ATR. Bất biến tuyệt đối: **không bao giờ tự nới lỏng mức dừng lỗ đã xác lập**. Chốt lời từng phần (`TP1/TP2/TP3`), giảm 35% vị thế khi động lượng đảo chiều/suy yếu, giữ phần còn lại bám xu hướng và đóng toàn bộ khi chạm giới hạn bảo vệ vốn bắt buộc.
- **Smart Hedging (mặc định OFF)**: So sánh minh bạch 3 phương án *Giữ vị thế* / *Giảm 40%* / *Phòng hộ 50% ngược chiều* kèm ước tính phí, funding, ký quỹ và rủi ro hợp nhất. Không dùng hedge để che giấu thua lỗ hay tăng đòn bẩy mất kiểm soát; luôn để **OFF** cho đến khi hoàn tất backtest mở rộng và paper trading.
- **AI Position Guardian**: Áp dụng cho cả lệnh `Bot` và `Thủ công` với 3 chế độ người dùng chọn: *Tự quản lý* (`manual`), *AI tư vấn* (`advisory` — mặc định), và *AI tự động* (`auto`).
- **Interactive Chart Trading, Candle Countdown & Smart Crosshair**: Hiển thị trực tiếp đường `ENTRY` (xanh dương + P/L USDT & % ROE), `TP` (xanh lá, kéo thả), `SL` (đỏ, kéo thả, tự cập nhật khi trailing), nút đóng `50%` / `Đóng` chỉ hiện khi rê chuột hoặc chạm, đặt lệnh nhanh từ mức giá biểu đồ có xác nhận, đồng hồ đếm ngược đóng nến TradingView-style cho `1m/5m/15m/30m/1H/4H/1D/1W` (đồng bộ giờ server, cảnh báo vàng khi còn ≤ 10 giây, không redraw canvas mỗi giây), và **Smart Crosshair** bám tâm ngắm tại mọi vị trí (kể cả vùng trống phía trước nến) hiển thị giá, % lệch so với thị trường, phân biệt rõ % biến động giá với % ROE trên ký quỹ kèm P/L ròng sau phí và thao tác đặt nhanh ENTRY/TP/SL. Mọi thao tác đều xác thực phía server, chặn nới SL sau 48h và ghi nhật ký đầy đủ.
- **Lưu ý Backtest thực tế**: Kiểm định sơ bộ trên 1.199 nến 15m đóng từ Bitget (`ZECUSDT`, 19/12/2026 – 31/12/2026, khớp nến kế tiếp, stop-first conservative, gồm phí/trượt giá/funding) chỉ nhằm nghiên cứu đối chứng, không bảo đảm hiệu quả tương lai. Chưa tái hiện được giao dịch riêng tư `#10, #11, #12` do container không có `DATABASE_URL` Neon production.
