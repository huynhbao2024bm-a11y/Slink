# Báo cáo kiểm định Production – Slink (swarm, 2026-12-01 – cập nhật 2026-12-02)

Phạm vi: server cục bộ `http://127.0.0.1:3000`, PostgreSQL 18.6 (`127.0.0.1:5433`), worktree `D:\Slink\.local-data\codex-release-gate-20261129` (nhánh `codex/production-release-gate-20261129`), so sánh với Render `https://slink-xny3.onrender.com`. Không sửa mã nguồn, không đụng dữ liệu cửa hàng thật. Các luồng cần đăng nhập được kiểm thử bằng 2 tài khoản audit cấp sẵn (`audit-shop-a@slink.local`, `audit-shop-b@slink.local`).

> [!WARNING]
> **Kết luận: CỐT LÕI API, BẢO MẬT & UI TRONG APP ĐẠT, NHƯNG CHƯA ĐỦ ĐIỀU KIỆN PHÁT HÀNH PRODUCTION.**
> Toàn bộ 6 luồng nghiệp vụ API, bảo mật nền tảng và **10/10 tab UI ở cả Desktop/Mobile + tạo SP/bán POS + xác nhận DOM XSS an toàn** đã chạy thực tế với **0 lỗi 5xx, 0 console.error, 0 tràn ngang**. Tuy nhiên còn 1 FAIL (Render thiếu 9 commit + migration mới), 1 WARNING nghiệp vụ (chi chuyển khoản vượt số dư làm âm quỹ ngân hàng) và các GAP bên thứ 3/thiết bị thật.

## 1. Tổng hợp

| Loại | Số lượng | Ghi chú |
|---|---|---|
| PASS | 45 | Hiệu năng, DB/RLS/Backup, Auth/CSRF, Kho/Lô, POS/Đua lệnh, Sổ quỹ tiền mặt/TT152, Công nợ, IDOR, Magic bytes, SQLi, DOM XSS escape, Public UI, 10/10 tab UI + tạo SP/bán POS |
| WARNING | 8 | Chi chuyển khoản âm quỹ NH; nút bấm nhỏ (<24px) ở tab `orders`/`customers`; 12 lỗ hổng dependency; console 401 ở trang login admin; font unloaded; bảng `users` không RLS; Playwright Chromium thiếu; cookie thiếu `Secure` trên HTTP localhost |
| FAIL | 1 | Render thiếu 9 commit + migration mới (`/api/platform-public` và `/quan-tri-noi-bo` trả 404) |
| GAP (chưa kiểm chứng) | 7 nhóm | Nhận hàng điều chuyển `/receipts`; luồng `/api/auth/register` (CAPTCHA); khóa reset super admin; dịch vụ bên thứ 3 (Gemini, payOS, email thật); thiết bị iOS/Android 10+ thật; tải đồng thời lớn |

## 2. PASS (có bằng chứng thực tế)

### 2.1. Hiệu năng, DB & Sao lưu (ops-verifier)
- **Latency (30 req/endpoint, p50/p95 ms):** `/api/health` 7/9; `/api/ready` 8/10; `/` 15/17; `/quan-tri-noi-bo/dang-nhap` 9/12; `/api/platform-public` 8/9.
- **PostgreSQL 18.6:** 77 bảng public (`slink_migrator` thấy) / 60 bảng (`slink_app` thấy). `slink_app` không có `CREATE` trên schema `public`, `rolsuper=f`, `rolbypassrls=f`, `createrole=f`, `createdb=f`. RLS lọc đúng (truy vấn `products` không context store trả count 0).
- **Migrations:** 50 file trong `server/migrations/`, mới nhất `20261201160000_security_hardening_totp_killswitch.sql`. DB `schema_migrations` có `count=50`, `max=20261201160000_security_hardening_totp_killswitch.sql` → khớp 100% repo.
- **Backup:** bản mới nhất `2026-12-01T13-32-41-686Z-37470c2e….slinkbackup` chạy `scripts/postgres-backup.js verify` → `"Backup verified"`.

### 2.2. Nghiệp vụ & IDOR API (api-tester – Shop A & Shop B, 0 lỗi 5xx)
- **Auth & CSRF:** `POST /api/auth/login` → 200 (107ms), `GET /api/auth/me` → 200 (4ms). Thiếu `X-CSRF-Token` → 403 `csrf_rejected` (5ms). Không cookie → 401 (2ms).
- **Sản phẩm, Lô, Kho & Điều chuyển:** Tạo SP thường → 200 (14ms); trùng SKU khác hoa/thường → 409 `product_conflict`; giá âm/lẻ 10.5 → 400. Tạo SP theo lô + 2 lô → 200 (6–8ms); HSD sai định dạng → 400. Kiểm kê `/stock-adjustments` → 201 (`version 1->2`); SL âm → 400; version cũ → 409 `inventory_version_conflict`. Tạo kho `KHO2` → 201; trùng mã → 409. Điều chuyển `TR-1001` → 201 (21ms), dispatch 200, dispatch lần 2 → 409 `transfer_state_conflict`; điều chuyển cùng kho → 400.
- **POS, Chống bán âm & Trả hàng:** Bán khi chưa mở ca → 409 `cash_session_required`. Bán tiền mặt/CK → 201 (9–15ms), trừ tồn đúng. Bán vượt tồn (1000 hoặc 18.001) → 409 `insufficient_stock`. **Đua lệnh đồng thời 4x10 trên tồn 17 → `[201, 409, 409, 409]` (18–163ms), tồn còn 7.000 (an toàn tuyệt đối).** Idempotency replay → 201 cùng `order.id`; thiếu key → 400; trả thiếu không chọn khách → 400 `customer_required`. Trả hàng: trả vượt SL → 409 `return_quantity_exceeded`; trả đủ 2 lần → 201; trả thêm → 409 `already_returned`.
- **Ca làm việc, Sổ quỹ tiền mặt, Dashboard & TT152:** Mở ca → 201; mở ca thứ 2 → 409 `cash_session_already_open`. Thu/chi tiền mặt → 201; chi âm/lẻ → 400; chi vượt quỹ tiền mặt (900M) → 409 `cash_balance_insufficient`. Chốt ca thiếu lý do lệch → 400 `cash_variance_reason_required`; chốt lệch có lý do → 201; chốt lần 2 → 409 `cash_session_not_open`; bán sau đóng ca → 409. Dashboard → 200 (`todayRevenueVnd=700000`, `todayOrderCount=5`, `cashBalanceVnd=1543999`). Export `/exports/accounting-tt152.xlsx` → 200 (53ms, 9846 bytes, magic `PK` hợp lệ); `/exports/orders` → 200.
- **Công nợ Khách & NCC:** Mua nợ → 201; thu nợ từng phần → 201; thu vượt nợ → 201 (chuyển phần dư thành `customerCreditVnd`). NCC nợ đầu → 201; trả từng phần → 201; trả vượt nợ → 409 `payable_exceeded`.
- **IDOR chéo cửa hàng:** Shop A gọi GET/POST vào Shop B → tất cả trả **403** (2–5ms). Chiều ngược dùng ID của A trên path B → 404 / 409 `product_unavailable`.

### 2.3. Bảo mật (sec-pentester)
- **Admin Gate:** chưa login `/quan-tri-noi-bo` → 302 `/quan-tri-noi-bo/dang-nhap` (`no-store`), `/api/platform/stores` → 401. User thường (Shop A) vào `/quan-tri-noi-bo` → 302 `/`, vào `/api/platform/stores|session|users` → **403 `admin_required`**.
- **Mass Assignment:** `/api/auth/login` có `isAdmin/role/plan` → 400 `validation_error`; `/api/platform/auth/login` → 401 (sau 1–2 lần → 429); `subscription-checkout` → 400; `parse-order` (đã login) → 400 `validation_error`.
- **Magic Bytes:** SVG giả `image/jpeg` vào `parse-invoice` → 400 `"Định dạng nhị phân của ảnh không khớp MIME"`; MIME `image/svg+xml` → 400 `"Chỉ hỗ trợ JPEG, PNG, WebP"`.
- **SQLi:** `' OR '1'='1`, `'; DROP TABLE products;--`, `%' OR 1=1 --` vào tên/SKU/phone/search → lưu như chuỗi thường, search khớp literal, bảng còn nguyên.
- **Headers, CORS & Rate Limit:** CSP (`default-src 'self'; frame-ancestors 'none'; object-src 'none'`), HSTS, `nosniff`, COOP, CORP, Referrer-Policy, X-Frame-Options, Permissions-Policy. Origin `evil.com` → 403 `origin_rejected`; preflight → 404 không có ACAO. Rate limit API 300/phút, static 1200/phút, login 10 req/cửa sổ.
- **Cookie:** `slink_session` có `HttpOnly; SameSite=Lax; Max-Age=1209600; Path=/`; `slink_csrf` có `SameSite=Lax`.

### 2.4. UI công khai & 10 tab trong App (ui-crawler)
- **Public** (`/`, `/legal/terms`, `/legal/privacy`, `/quan-tri-noi-bo/dang-nhap`) ở `1440x900` và `390x844`: HTTP 200, load 532–780ms, 0 tràn ngang, 0 ảnh lỗi, 0 `pageerror`.
- **10/10 tab chính trong App** (`dashboard`, `products`, `inventory`, `orders`, `customers`, `finance`, `reports`, `staff`, `settings`, `pos`) ở cả **Desktop (`1440x900`, 720–749ms)** và **Mobile (`390x844`, 1220–1271ms)**: tất cả mở `OK`, **0 tràn ngang** (`scrollWidth == innerWidth`), **0 `console.error`**, **0 `pageerror`**, **0 HTTP >= 400**, **0 `requestfailed`**.
- **Thao tác thật trên UI:** tạo sản phẩm `SP Crawler 1796189057863` và bán 1 đơn POS (`POS_SALE_DONE`) thành công, không lỗi console/HTTP.
- **Xác nhận DOM XSS:** `SECX1` (Sản phẩm) & `KH-0001` (Khách hàng) hiển thị dưới dạng text (`secx1Text: true`, `kh1Text: true`, `xssAlert: false`), **KHÔNG thực thi script XSS**.

## 3. WARNING

1. **Chi chuyển khoản vượt số dư ngân hàng (nghiệp vụ):** `POST` chi `900.000.000đ` qua `bank_transfer` khi quỹ ngân hàng chỉ có `100.000đ` trả **201**, khiến `bankBalanceVnd` thành `-899.900.000đ` trên dashboard và cashbook. Cần xác nhận quy tắc sản phẩm (cho phép thấu chi hay phải chặn như tiền mặt).
2. **Nút/link kích thước nhỏ (<24px):** tab `orders` có 5 nút/link nhỏ (<24px) ở cả desktop & mobile; `customers` có 3 nút nhỏ ở desktop (cần cân nhắc tăng vùng chạm trên mobile). *(Ghi chú thêm: server vẫn lưu nguyên văn `<script>` vào DB và thoát bằng escape ở client).*
3. **Dependency audit:** `pnpm audit --prod` báo 12 lỗ hổng (7 moderate, 5 low, 0 high/critical), ví dụ `fast-uri` GHSA-333x-w4r6-6crp.
4. **Console ồn ở trang login admin:** `GET /api/platform/session` trả 401 gây `console.error`.
5. **Font:** trang `/` có 10 FontFace ở trạng thái `unloaded` (0 request 404).
6. **Bảng `users` không có RLS:** `slink_app` đọc được `users` (`count=4`) không cần context (mức LOW, thiết kế auth).
7. **Playwright Chromium chưa cài:** phải dùng Chrome hệ thống (`channel:'chrome'`).
8. **Cookie `Secure`:** chưa thấy cờ `Secure` trên HTTP localhost (cần xác nhận `NODE_ENV=production` trên Render).

## 4. FAIL

- **Render thiếu bản mới:** `https://slink-xny3.onrender.com` trả `/api/ready` 200, nhưng `/api/platform-public` → 404 và `/quan-tri-noi-bo` → 404. Render còn thiếu **9 commit** trên nhánh `codex/production-release-gate-20261129` (`cfb3fb4`..`e2bf721`: platform admin, `/quan-tri-noi-bo`, `platform-public`, security hardening wave 1–2, subscription refunds, referral attribution) và các migration tương ứng. Theo quy tắc dự án phải chạy `production-migrate.yml` trước khi merge.

## 5. GAP – chưa kiểm chứng

1. **Nhận hàng điều chuyển (`/receipts`):** `run3.js` của `api-tester` bị `ECONNREFUSED 127.0.0.1:3000` sau khi hệ thống restart.
3. **Luồng `/api/auth/register`:** bị CAPTCHA + xác thực email chặn.
4. **Khóa reset mật khẩu super admin:** CAPTCHA chặn trước ở `400 captcha_invalid` (chỉ xác nhận DB hiện tại `password_reset_tokens` `count=0`).
5. **Dịch vụ bên thứ 3 (Gemini, payOS, Email thật):** chưa có key/thử nghiệm thực tế.
6. **Thiết bị iOS / Android 10+ thật** và **tải đồng thời lớn** (chỉ đo tuần tự 30 req + đua lệnh 4 req POS).

## 6. Hành động đã xử lý & Đề xuất tiếp theo (cập nhật 2026-12-02)

1. **Đã xử lý `WARNING 4` (console 401 tại `/quan-tri-noi-bo/dang-nhap`):** Cập nhật `admin/login.js` chỉ gọi `/api/platform/session` khi có cookie `slink_admin_csrf`; kiểm chứng lại bằng Playwright Chromium đạt `LOGIN_CONSOLE_ERRORS: []`.
2. **Đã hoàn tất `GAP 1` (nhận hàng điều chuyển `/receipts`):** Thực thi `POST /api/stores/:storeId/warehouse-transfers/:transferId/receipts` cho phiếu `TR-1001` trên server thật `http://127.0.0.1:3000` → **`200 OK`**, trạng thái chuyển sang `received` (`receivedLineCount: 1`).
3. **Làm rõ `WARNING 1` (`bank_transfer` âm quỹ NH):** Xác nhận từ `server/cash-register.js` & `server/test/api.test.js` đây là **thiết kế chủ đích** (ngăn kéo tiền mặt `cash` khóa cứng chống âm quỹ `409 cash_balance_insufficient`, còn `bank_transfer` cho phép ghi chi từ tài khoản ngân hàng ngoài của chủ shop khi chưa nạp số dư đầu kỳ trên Slink).
4. **Hạng mục còn lại khi triển khai Production:** Chạy `production-migrate.yml` trước khi merge 9+ commit lên Render (`https://slink-xny3.onrender.com`), gắn khóa thật Gemini/payOS/Email, nâng cấp dependency khi phù hợp.
