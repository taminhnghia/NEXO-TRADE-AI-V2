# NEXO Trade AI V5.9.2 – Release Report

- **Target Version**: `5.9.2` (Autonomous BOT Hardening & Final Integration)
- **Official Repository**: `https://github.com/taminhnghia/NEXOTradeAI` (baseline `c2d9255`, branch mục tiêu: `release/v5.9.2-autonomous`)
- **AIS Development Repository**: `https://github.com/taminhnghia/NEXO-TRADE-AI-V2` (điểm tiếp nối: `22cce8e8`)
- **Production Domain**: `https://nexotradeai.vercel.app/` *(chưa triển khai Production)*
- **Safety Invariants**: `PAPER_ONLY = true`, `LIVE_TRADING_ENABLED = false` (giao dịch thật luôn **OFF**)

## 1. Tóm tắt thay đổi hoàn thiện (P0.1 – P0.6 + Integration Hardening)

| Hạng mục | Trạng thái | Chi tiết chính |
| --- | --- | --- |
| **BOT Autonomous 24/7 (P0.1)** | Hoàn tất | Hỗ trợ `GET/POST /api/bot?action=tick` (và `/api/bot/tick` qua Vercel rewrite) xác thực bằng `CRON_SECRET` Bearer (`timingSafeEqual`) hoặc phiên hợp lệ; chế độ `SERVER_IN_PROCESS` hỗ trợ `DISABLE_IN_PROCESS_SCHEDULER=true` & shutdown sạch (`SIGTERM`/`SIGINT`). Phân biệt heartbeat trình duyệt và nhịp thực thi server; không hiển thị `RUNNING` lành mạnh nếu tick server quá hạn. |
| **Distributed Execution Lock (P0.2)** | Hoàn tất | Khóa nguyên tử trên Neon (`exec_id`, `exec_lease_until`, `fencing_token` tăng đơn điệu, `processed_exec_ids` ring buffer); chặn 2 thiết bị cùng START, 2 server chạy tick trùng, và loại bỏ mọi tick cũ sau `STOP`/`PAUSE`/`TAKEOVER` (`STALE_FENCING_TOKEN`). |
| **Cloud Data Integrity (P0.3)** | Hoàn tất | Atomic commit kiểm tra `exec_id` + `fencing_token` + `expectedWorkspaceRevision` trong cùng transaction; xử lý `REVISION_CONFLICT` mà không báo thành công giả; fail-closed HTTP `503 DATABASE_UNAVAILABLE` trên production hoặc khi đã cấu hình `DATABASE_URL` (không fallback về file JSON cục bộ). |
| **Auth 48H & Bảo mật (P0.4)** | Hoàn tất | Kiểm tra hạn 48h ở **mọi** server tick (chuyển `RUNNING → PAUSED` ngay cả khi không có tín hiệu) nhưng vẫn duy trì SL/TP/thanh lý cho vị thế mở. Đăng nhập không tự khởi động BOT. Heartbeat không gia hạn 48h và không tự tiếp quản phiên khác. Bổ sung cảnh báo sớm khi còn ≤ 6 giờ trước hạn 48h. Token phiên chỉ lưu trong bộ nhớ JS. |
| **Capital Protection & Strategy (P0.5)** | Hoàn tất | Giữ nguyên toàn bộ module tính toán & chiến lược V5.8.4 (`indicators.js`, `margin-mode.js`, `portfolio.js`, `manual-protection.js`, `protection.js`). Tách riêng `targetHit` và `locked`; đạt mục tiêu vẫn tiếp tục quét tín hiệu nếu chưa vi phạm giới hạn rủi ro. Không ép mở lệnh, không tự tăng đòn bẩy; kiểm tra chặt quote tươi (`price`/`bid`/`ask`/`mark`) và nến đã đóng liên tục. |
| **UI/UX & Chart Layout Sync (P0.6)** | Hoàn tất | Giữ nguyên giao diện V5.8.4, biểu đồ trung tâm, EMA89/EMA200/RSI/MFI/MACD/Volume/Supertrend, Fibonacci, lịch sử giao dịch và ticket thủ công. Gộp cụm trạng thái Cloud & BOT gọn nhẹ (`Cloud đồng bộ`, `BOT server`, `Nhịp server`), tách rõ *Mục tiêu lợi nhuận* và *Khóa bảo vệ vốn*. Bổ sung đồng bộ `chartLayout` (`nexo-chart-layout-v1`) an toàn (giới hạn ≤ 8 KB) giữa Desktop và Mobile. |
| **Integration Cleanup** | Hoàn tất | Khôi phục đầy đủ `rewrites` từ baseline `c2d9255` trong `vercel.json` (kèm `/api/sync/:action` cho `import-legacy`). Loại bỏ toàn bộ dependency React/Vite/Tailwind/Gemini/Lucide/TS/Express/dotenv thừa — chỉ giữ duy nhất `@neondatabase/serverless` (`^1.0.2`, locked `1.2.2`). Viết lại `server.js` bằng module thuần Node.js (`node:http`, `node:fs`, `node:path`). Xóa `public/assets/aistudio/` và `bun.lock`. |

## 2. Xác minh giới hạn gói miễn phí (Scheduler & Infrastructure)

- **Vercel Hobby (Miễn phí)**: Built-in Cron chỉ hỗ trợ tần suất **1 lần/ngày** (không hỗ trợ `*/1 * * * *`), do đó **không** đặt minute-cron trong `vercel.json` để tránh lỗi deploy. Giữ 4 serverless functions (`db-health`, `auth`, `sync`, `bot`).
- **Scheduler ngoài miễn phí đề xuất**: `cron-job.org` (free tier hỗ trợ gọi mỗi 1–2 phút) trỏ tới `POST https://nexotradeai.vercel.app/api/bot?action=tick` với header `Authorization: Bearer <CRON_SECRET>`, hoặc GitHub Actions schedule `*/5 * * * *`.
- **Chi phí**: **0 USD** — không tạo database, project hay gói trả phí mới.
- **Neon Free**: Tương thích `scale-to-zero`; tối ưu không ghi DB khi nến chưa đổi và không có sự kiện mới.

## 3. Danh sách file thay đổi / bổ sung / loại bỏ

### Cập nhật
- `vercel.json` (khôi phục 3 rewrites từ `c2d9255` + bổ sung `/api/sync/:action`)
- `package.json` & `package-lock.json` (chỉ giữ `@neondatabase/serverless@1.2.2`, version `5.9.2`, `name: "nexotradeai"`)
- `server.js` (thuần Node.js built-ins, không cần `express`/`dotenv`, hỗ trợ `DISABLE_IN_PROCESS_SCHEDULER=true`)
- `.env.example` (loại bỏ placeholder Gemini/`APP_URL`, chỉ còn biến thực tế)
- `api/_lib/constants.js` (V5.9.2 constants, distributed lock helpers, `chartLayout` sanitization)
- `api/_lib/storage.js` (fail-closed prod, fencing token, `acquireExecutionLock`, `commitBotTickAtomic`)
- `api/_lib/botEngine.js` (distributed tick lock, 48h check mọi tick, SL/TP sau 48h, `targetHit`/`locked` tách biệt)
- `api/bot.js`, `api/sync.js`, `api/auth.js` (fail-closed `503`, trả `executionHealth`)
- `public/cloud-sync.js` (cụm trạng thái gọn, cảnh báo sớm trước hạn 48h, đồng bộ `chartLayout`, không dùng `innerHTML`)
- `public/index.html` (chỉ cập nhật cache-buster `cloud-sync.js?v=5.9.2`)
- `scripts/test-v592-hardening.mjs` (mở rộng đầy đủ kịch bản đồng thời, takeover, targetHit, chartLayout, rewrites)

### Bổ sung
- `neon/003_v592_autonomous_hardening.sql` (migration cộng thêm, idempotent, không xóa dữ liệu)
- `scripts/test-v592-migration.mjs` (kiểm thử tĩnh & phi phá hủy chuỗi `001 → 002 → 003`)
- `NEXO_V592_RELEASE_REPORT.md`
- `MERGE_GUIDE.md`
- `DEPLOYMENT_GUIDE.md`
- `ROLLBACK_GUIDE.md`
- `NEXO_V593_ADAPTIVE_RISK_DESIGN.md`

### Loại bỏ
- `public/assets/aistudio/NEXO-V592-REVIEW_24ec90c3.txt` (và thư mục `public/assets/aistudio`, `public/assets`)
- `bun.lock`

## 4. Kết quả kiểm thử thực tế

- **`npm ci`**: PASS (`added 1 package, and audited 2 packages in 1s — found 0 vulnerabilities`).
- **`npm test` (14/14 bộ)**: **PASS** (11 bộ regression V5.8.4 + `test-v590-unified.mjs` + `test-v592-hardening.mjs` + `test-v592-migration.mjs`).
- **`npm run build` & `npm run lint`**: Kiểm tra cú pháp sạch (sẽ xác minh lại ở bước chốt turn).
- **Migration Neon 003**: Đã kiểm thử **tĩnh & phi phá hủy** (`001 → 002 → 003`, không `DROP`/`TRUNCATE`/`DELETE`, có `BEGIN/COMMIT`, `IF NOT EXISTS`, giữ nguyên RLS, khớp toàn bộ cột trong `api/_lib/storage.js`). **Chưa chạy trực tiếp trên Neon thật** vì container không có `DATABASE_URL` và không có `psql`.

## 5. Blocker còn tồn tại & Lưu ý trung thực

1. **Git / GitHub Commit & Push**: Workspace AI Studio hiện không có thư mục `.git` và không có GitHub token trong container — **chưa thể tạo commit SHA mới hay push trực tiếp** lên `NEXO-TRADE-AI-V2` hoặc `NEXOTradeAI`. Vui lòng dùng nút **GitHub** trên giao diện AI Studio để đồng bộ, sau đó tích hợp có chọn lọc theo `MERGE_GUIDE.md`.
2. **Vercel Preview / Production Deployment**: Không có Vercel CLI token/quyền truy cập team trong container. Chưa tạo Preview Deployment và chưa chuyển Production (đúng yêu cầu chờ nghiệm thu).
3. **Neon Migration 003 trên DB thật**: Chưa thực thi trên Neon PostgreSQL vì container không có `DATABASE_URL`. Cần owner chạy `neon/003_v592_autonomous_hardening.sql` sau khi xác minh backup theo `DEPLOYMENT_GUIDE.md`.
4. **`metadata.json`**: Là file metadata nội bộ bắt buộc của workspace AI Studio — **không copy** sang repository chính thức `NEXOTradeAI`.
5. **Chế độ Private repo**: Kiểm soát hiển thị repository (Private/Public) cần thực hiện trên GitHub Settings của `NEXO-TRADE-AI-V2`.
6. **Kiểm thử E2E thật trên Preview**: Các kịch bản kết nối Neon live, đóng toàn bộ trình duyệt với cron thật và giao diện thực tế trên Desktop/Mobile cần xác minh lại trên Vercel Preview sau khi gắn `DATABASE_URL` + `ADMIN_PASSCODE` + `CRON_SECRET`.
