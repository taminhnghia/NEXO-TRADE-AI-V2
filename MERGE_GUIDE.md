# Hướng dẫn hợp nhất V5.9.2 vào `taminhnghia/NEXOTradeAI`

- **Repository chính thức**: `https://github.com/taminhnghia/NEXOTradeAI`
- **Baseline gốc**: `c2d9255` (V5.9.1 Vercel API routing)
- **Nhánh tích hợp mục tiêu**: `release/v5.9.2-autonomous`
- **Nguyên tắc**: Hợp nhất **có chọn lọc**, **không** ghi đè `main`, **không** force push, **không** đưa file nội bộ AIS hoặc dữ liệu cục bộ vào repository chính thức.

## 1. File **COPY / CẬP NHẬT** sang nhánh `release/v5.9.2-autonomous`

```text
vercel.json
package.json
package-lock.json
.env.example
api/_lib/constants.js
api/_lib/storage.js
api/_lib/botEngine.js
api/auth.js
api/bot.js
api/sync.js
neon/003_v592_autonomous_hardening.sql
public/cloud-sync.js
public/index.html
scripts/test-v592-hardening.mjs
scripts/test-v592-migration.mjs
NEXO_V592_RELEASE_REPORT.md
MERGE_GUIDE.md
DEPLOYMENT_GUIDE.md
ROLLBACK_GUIDE.md
NEXO_V593_ADAPTIVE_RISK_DESIGN.md
```

## 2. File **KHÔNG COPY** sang repository chính thức

- `metadata.json` (metadata nội bộ của AI Studio)
- `.aistudio/` (thư mục nền tảng AI Studio)
- `.data/` hoặc `.data/nexo-store.json` (dữ liệu runtime cục bộ — đã có trong `.gitignore`)
- `.env`, `.env.local` (chứa secret — tuyệt đối không commit)
- `public/assets/aistudio/` *(đã xóa hoàn toàn)*
- `bun.lock` *(đã xóa hoàn toàn)*
- `server.js` *(tùy chọn: chỉ copy nếu bạn muốn chạy bản Node thuần không dùng Express trên máy chủ tự quản/local; Vercel serverless **không** cần `server.js`)*

## 3. Lệnh Git chuẩn để tích hợp an toàn

```bash
# 1. Clone repo chính thức và tạo nhánh từ baseline c2d9255 (hoặc main nếu đã đồng bộ c2d9255)
git clone https://github.com/taminhnghia/NEXOTradeAI.git
cd NEXOTradeAI
git fetch origin
git checkout -b release/v5.9.2-autonomous c2d9255

# 2. Copy các file ở Mục 1 từ bản V2 đã đồng bộ (không copy Mục 2)

# 3. Kiểm tra không có secret, file .data, public/assets/aistudio
git status
grep -rnIE 'AIza|sk-|ghp_|postgres://|postgresql://|innerHTML' api/ public/cloud-sync.js neon/ || echo "CLEAN"

# 4. Kiểm tra cài đặt sạch & toàn bộ 14 bộ test
npm ci
npm test
npm run build
npm run lint

# 5. Commit & push nhánh release (KHÔNG force push, KHÔNG push thẳng main)
git add -A
git commit -m "feat(v5.9.2): autonomous bot hardening, distributed lock, fencing token, and integration cleanup"
git push -u origin release/v5.9.2-autonomous
```

## 4. Tạo Pull Request & rà soát

- Mở Pull Request từ `release/v5.9.2-autonomous` → `main` trên GitHub.
- Kiểm tra diff bảo đảm:
  - Không thay đổi chiến lược V5.8.4 (`public/indicators.js`, `public/protection.js`, `public/portfolio.js`, `public/margin-mode.js`, `public/manual-protection.js`, `public/futures.js`, `public/app.js`, `public/whitepaper.md`).
  - `vercel.json` giữ nguyên `headers` và đủ 4 `rewrites` API.
  - `package.json` chỉ có `@neondatabase/serverless`.
  - Không có `public/assets/aistudio/` hay bất kỳ secret nào.
- Chỉ merge vào `main` sau khi Preview Deployment, migration `003` và kiểm thử nghiệm thu đạt yêu cầu.
