# Hướng dẫn triển khai Vercel Preview & Production – NEXO V5.9.2

- **Production Domain hiện hữu**: `https://nexotradeai.vercel.app/`
- **Quy tắc bắt buộc**: **Không** tạo Vercel project mới, **không** tạo Neon database mới, **không** tạo tên miền mới, **không** nâng cấp gói trả phí, **không** bật giao dịch thật.

## 1. Xác minh Vercel Project hiện hữu (bắt buộc trước khi deploy)

Trong **Vercel Dashboard** → project `nexotradeai`:
- Đúng **Team / Account** sở hữu `https://nexotradeai.vercel.app/`.
- **Git Repository**: `taminhnghia/NEXOTradeAI`.
- **Production Branch**: `main`.
- **Framework Preset**: `Other` (`framework: null`), **Build Command**: trống, **Output Directory**: `public`.
- Ghi lại **Production Deployment URL/ID hiện tại** để dùng cho `ROLLBACK_GUIDE.md`.

## 2. Xác minh biến môi trường (đã cấu hình trên Vercel — giữ nguyên)

| Biến | Bắt buộc trên Vercel | Mục đích |
| --- | --- | --- |
| `DATABASE_URL` | **Có** | Chuỗi kết nối Neon PostgreSQL (runtime role không phải superuser, không `BYPASSRLS`). Thiếu biến này app sẽ fail-closed `503`. |
| `ADMIN_PASSCODE` | **Khuyến nghị mạnh** | Passcode máy chủ bảo vệ đăng nhập (ghi đè thiết lập đầu tiên). |
| `CRON_SECRET` | **Có** (nếu dùng scheduler ngoài) | Chuỗi ngẫu nhiên ≥ 32 ký tự để gọi `POST /api/bot?action=tick` qua `Authorization: Bearer <CRON_SECRET>`. |
| `DISABLE_IN_PROCESS_SCHEDULER` | Không | Chỉ dùng trên host Node tự quản khi tắt interval nội bộ. |

> Không đặt bất kỳ secret nào vào `public/`, `package.json`, `vercel.json` hoặc GitHub repository.

## 3. Chạy Migration Neon `003` (trước khi thử Preview/Production)

1. Xác nhận backup / Neon branch snapshot của database hiện hữu.
2. Đảm bảo `neon/001_paper_journal.sql` và `neon/002_v590_cloud_sync_auth_bot.sql` đã được áp dụng trước đó.
3. Mở **Neon SQL Editor** (đúng project & branch production đang dùng), chạy nội dung file **`neon/003_v592_autonomous_hardening.sql`**.
   - Migration chạy trong `BEGIN; ... COMMIT;`, **chỉ thêm cột mới** trên `nexo.bot_lock` và constraint kiểm tra `processed_exec_ids`.
   - **Không** reset, **không** xóa bảng, **không** chạm `nexo.paper_workspace`, `nexo.paper_events`, hay `nexo.auth_sessions`.
4. Xác minh nhanh (chỉ đọc):
   ```sql
   SELECT column_name
   FROM information_schema.columns
   WHERE table_schema = 'nexo' AND table_name = 'bot_lock'
     AND column_name IN ('exec_id','exec_lease_until','fencing_token','last_client_heartbeat_at','last_server_heartbeat_at','processed_exec_ids');
   ```
   Phải trả về đủ **6 dòng**.

## 4. Triển khai Preview Deployment để nghiệm thu

1. Push nhánh `release/v5.9.2-autonomous` lên `taminhnghia/NEXOTradeAI`.
2. Vercel tự tạo **Preview Deployment URL** riêng (không ảnh hưởng `https://nexotradeai.vercel.app/`).
3. Checklist nghiệm thu Preview:
   - `GET /api/db-health` → `200` (`version: "5.9.2"`, `paperOnly: true`, `liveTradingEnabled: false`).
   - `GET /api/auth/status` → `200` (`storageBackend: "neon-postgres"`, `storageConnected: true`).
   - `GET /api/sync` (chưa đăng nhập) → `401`.
   - Đăng nhập Desktop & Mobile → đồng bộ đúng số dư, vị thế, lịch sử, cấu hình BOT, mục tiêu và `chartLayout`.
   - Kiểm tra 2 thiết bị cùng bấm **Bắt đầu BOT** → chỉ 1 thiết bị giữ khóa, thiết bị còn lại nhận cảnh báo `409`.
   - Kiểm tra `POST /api/bot?action=tick` với `Authorization: Bearer <CRON_SECRET>` → `200` và cập nhật *Nhịp server gần nhất*.
   - Kiểm tra biểu đồ, EMA89/EMA200/RSI/MFI/MACD/Volume/Supertrend, Fibonacci, OHLC hover và ticket thủ công hoạt động bình thường.
   - Đóng toàn bộ trình duyệt, chờ 2–3 nhịp cron, mở lại xác nhận `tickCount` tăng và trạng thái chuẩn.

## 5. Thiết lập Scheduler miễn phí (Vercel Hobby compatible)

Vercel Hobby chỉ hỗ trợ cron 1 lần/ngày. Chọn **1 trong 2** cách miễn phí:

- **Cách A (Khuyến nghị — 1–2 phút/lần)**: Tạo account miễn phí trên `cron-job.org` → tạo job gọi:
  - Method: `POST`
  - URL: `https://nexotradeai.vercel.app/api/bot?action=tick`
  - Header: `Authorization: Bearer <CRON_SECRET>`
  - Interval: mỗi `1` hoặc `2` phút (nhớ giữ `BOT_TICK_STALE_MS` mặc định `300000` ms = 5 phút cho `VERCEL_CRON_COMPAT`).
- **Cách B (GitHub Actions — miễn phí, 5 phút/lần)**: Dùng workflow có `schedule: [{ cron: '*/5 * * * *' }]` trong repo private, đọc `secrets.NEXO_TICK_URL` và `secrets.CRON_SECRET`.

## 6. Chuyển Production (chỉ sau khi TIM phê duyệt)

Chỉ thực hiện khi:
- CI (`npm ci`, `npm test`, `npm run build`, `npm run lint`) PASS.
- Migration `003` đã xác minh đủ 6 cột trên Neon thật.
- Preview Deployment đạt toàn bộ checklist Mục 4.
- **TIM xác nhận phê duyệt** → Merge PR `release/v5.9.2-autonomous` vào `main` trên GitHub để Vercel tự deploy lên `https://nexotradeai.vercel.app/`.
