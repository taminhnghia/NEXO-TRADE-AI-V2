# Hướng dẫn Rollback – NEXO Trade AI V5.9.2

## 1. Nguyên tắc an toàn

Migration `neon/003_v592_autonomous_hardening.sql` là **additive-only (chỉ thêm cột mới)**. Do đó:
- Code cũ (baseline `c2d9255` / V5.9.0 / V5.9.1) **vẫn tương thích hoàn toàn** với schema sau khi chạy `003`.
- **Tuyệt đối KHÔNG** chạy `DROP COLUMN` hoặc restore snapshot ghi đè làm mất giao dịch mới phát sinh, trừ khi có sự cố hỏng dữ liệu nghiêm trọng được xác nhận.

## 2. Rollback ứng dụng trên Vercel (nhanh nhất, < 1 phút)

1. Mở **Vercel Dashboard** → project `nexotradeai` → **Deployments**.
2. Tìm bản Production **baseline `c2d9255` (hoặc deployment ổn định gần nhất trước V5.9.2)**.
3. Bấm menu `…` → **Promote to Production** (Instant Rollback).
4. Xác minh lại:
   - `https://nexotradeai.vercel.app/api/db-health` trả `200`.
   - Số dư, vị thế đang mở và lịch sử giao dịch trên Desktop/Mobile nguyên vẹn.

## 3. Tạm dừng khẩn cấp Autonomous Scheduler (nếu có bất thường)

1. Vào **cron-job.org** (hoặc GitHub Actions) → **Disable** job gọi `/api/bot?action=tick`.
2. Trên giao diện Cloud & BOT → bấm **Dừng & Mở khóa** (`STOP`) để giải phóng khóa `nexo-primary-bot`.
3. Các vị thế đang mở vẫn hiển thị bình thường để người dùng chủ động đặt/chỉnh SL/TP hoặc đóng lệnh giấy thủ công.

## 4. Rollback trên Git (nếu đã merge vào `main`)

Không force-push `main`. Tạo commit revert sạch:

```bash
git checkout main
git pull origin main
git revert -m 1 <MERGE_COMMIT_SHA_V592>
git push origin main
```

## 5. Xử lý cơ sở dữ liệu Neon

- Bình thường **giữ nguyên** 6 cột mới của `nexo.bot_lock` (`exec_id`, `exec_lease_until`, `fencing_token`, `last_client_heartbeat_at`, `last_server_heartbeat_at`, `processed_exec_ids`) vì chúng không ảnh hưởng code cũ.
- Chỉ khi cần phục hồi thảm họa mới tạo **Neon branch mới** từ điểm backup trước migration để đối chiếu dữ liệu trước khi đổi kết nối.

## 6. Thông tin cần ghi lại trước giờ G (để TIM điền khi có quyền Vercel)

- Previous Stable Deployment ID: `____________________`
- Previous Stable Git SHA: `c2d9255` (xác nhận lại trước khi merge)
- Neon Backup / Branch Snapshot Timestamp: `____________________`
- External Scheduler Job ID: `____________________`
