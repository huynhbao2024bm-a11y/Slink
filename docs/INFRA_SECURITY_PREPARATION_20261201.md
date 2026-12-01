# Chuẩn bị Hạ tầng (Oracle Cloud Free + Domain `.com.vn`) & Kế hoạch Khóa cứng Bảo mật Slink

> **Trạng thái:** TÀI LIỆU CHUẨN BỊ SẴN — **CHƯA TRIỂN KHAI**.  
> Chỉ thực hiện khi có lệnh xác nhận của chủ sở hữu sản phẩm. Toàn bộ production hiện hành (`Render` + `Supabase`) không bị tác động bởi tài liệu này.

---

## 1. Chuẩn bị cho Custom Domain (`.com.vn`) — Không làm gián đoạn hệ thống đang chạy

Khi đăng ký xong tên miền `.com.vn` (ví dụ `slink.com.vn`), cần xử lý đồng bộ toàn bộ các điểm neo tên miền đang mặc định trỏ về `https://slink-xny3.onrender.com`:

1. **Giữ một Origin duy nhất cho Frontend + API (`/api/*`):**
   - Dùng chung `https://slink.com.vn` (hoặc `https://app.slink.com.vn`) cho cả giao diện PWA và toàn bộ route `/api/*` + `/quan-tri-noi-bo` + `/goi-slink`.
   - Không tách Frontend sang domain gốc khác API (`vercel.app` vs `onrender.com`) để Cookie phiên `HttpOnly` + `SameSite` hoạt động ổn định trên Safari/iOS/Android WebView.
2. **Các vị trí trong mã nguồn & dịch vụ ngoài cần cập nhật khi chuyển sang `.com.vn`:**
   - Biến môi trường máy chủ: `PUBLIC_ORIGIN=https://<ten-mien-moi>`.
   - Mặc định fallback trong mã nguồn: [`server/index.js`](../server/index.js#L181) (`DEFAULT_PUBLIC_ORIGIN`), [`android/app/build.gradle`](../android/app/build.gradle#L5) (`slinkOrigin`), [`.github/workflows/production-release.yml`](../.github/workflows/production-release.yml#L130) và [`.github/workflows/uptime-monitor.yml`](../.github/workflows/uptime-monitor.yml#L26).
   - **Firebase Auth & Google Sign-In:** Thêm tên miền `.com.vn` vào *Authorized domains* trong Firebase Console và OAuth Redirect URIs trong Google Cloud Console **trước khi** đổi DNS.
   - **payOS & Webhook ngân hàng:** Đăng ký thêm/chuyển URL webhook (`/api/webhooks/payos-subscriptions`, webhook cửa hàng nếu có) sang tên miền `.com.vn` với chứng chỉ HTTPS hợp lệ.
   - **Google Search Console & SEO:** Cập nhật/xác minh property cho `.com.vn` để `/sitemap.xml` và `/robots.txt` sinh đúng `canonical`.
3. **Kế hoạch chuyển mượt cho Android APK (Zero-Downtime):**
   - Các bản APK đã cài trên máy khách hiện trỏ `https://slink-xny3.onrender.com` ở [`android/app/build.gradle`](../android/app/build.gradle#L5).
   - **Không tắt domain cũ đột ngột:** Khi lên `.com.vn`, giữ Render/alias cũ hoặc cấu hình chuyển tiếp an toàn trong thời gian chuyển giao; phát hành bản APK mới trỏ trực tiếp `.com.vn` (cộng `versionCode + 1`, sinh `android-update.json` bằng `scripts/android-release-manifest.js`) để máy Android tự cập nhật qua `AppUpdater.java` trước khi thu hồi địa chỉ cũ.

---

## 2. Chuẩn bị chuyển sang Oracle Cloud Free — Không gián đoạn

### 2.1. Khuyến nghị tài nguyên Oracle Cloud Always Free
- **Ưu tiên VM Ampere A1 Flex (ARM64, Ubuntu 24.04 LTS):** chọn `2–4 OCPU` + `12–24 GB RAM` (hoặc ít nhất 1 OCPU / 6 GB RAM) + `50–100 GB Boot Volume`.
  - Lợi thế lớn so với gói Render 512MB RAM: đủ dư địa chạy Node.js v24 + `sharp` (xử lý ảnh sản phẩm/phiếu nhập) và thậm chí tự chạy **PostgreSQL 18 riêng** nếu muốn thoát giới hạn dung lượng 500MB của Supabase Free.
  - Nếu dùng **VM.Standard.E2.1.Micro (x86 1 GB RAM):** bắt buộc bật Swap `2 GB`, giữ `sharp.concurrency(1)` và giới hạn `--max-old-space-size` cho Node.js.

### 2.2. Kết nối Cloudflare + Chống đi vòng IP gốc
- Dùng **Cloudflare Free** làm DNS & CDN/WAF phía trước.
- Hai lựa chọn đóng cổng gốc an toàn:
  1. **Khuyến nghị nhất — Cloudflare Tunnel (`cloudflared`):** Không cần mở port `80`/`443` ra Internet trên Oracle Security List/UFW, giấu hoàn toàn IP công khai của VM Oracle, tự động kết thúc TLS ra edge Cloudflare.
  2. **Nếu mở port `443` qua Nginx/Caddy:** Bắt buộc giới hạn Firewall Oracle Security List/UFW chỉ nhận dải IP của Cloudflare + chèn Header bí mật `X-SLINK-Origin-Secret` từ Cloudflare Transform Rule (miễn trừ nội bộ `127.0.0.1` cho `GET /api/health` và `GET /api/ready`).
- Trên máy chủ Node/Fastify: bật `trustProxy` đúng phạm vi (chỉ tin Cloudflare / Nginx loopback, không tin bừa `X-Forwarded-For` giả từ bên ngoài để bảo vệ `rateLimit` và log IP).

### 2.3. Lộ trình chuyển đổi 0 gián đoạn (Blue-Green Cutover)
1. **Chuẩn bị trước trên Oracle VM (chưa trỏ domain chính):**
   - Cài Node.js `24.22.0` (theo `.nvmrc`), `pnpm 11.25.0`, dịch vụ `systemd` cho Slink, kiểm tra backup/restore PostgreSQL trên môi trường tạm.
   - Chạy thử trên domain phụ (ví dụ `oracle-stage.slink.com.vn`), nghiệm thu `/api/ready`, luồng POS, ảnh, AI, payOS sandbox, Android test APK.
2. **Quyết định điểm đặt Database:**
   - *Phương án ít rủi ro nhất khi chuyển máy:* Bước 1 giữ **Supabase PostgreSQL** làm DB chung để **không phải cắt ghi (write freeze)** trong lúc đổi compute từ Render sang Oracle.
   - *Phương án tự chủ toàn bộ chi phí 0đ sau đó:* Khi ổn định, diễn tập dump mã hóa + restore sang PostgreSQL 18 trên Oracle (với 2 vai trò `slink_migrator` / `slink_app` và backup AES-256 đẩy Cloudflare R2 hằng đêm) trong khung giờ thấp điểm 02:00 sáng (~5 phút bảo trì thông báo qua banner `platform_config.maintenance`).
3. **Cutover & Rollback:**
   - Giảm TTL DNS về `Auto/60s` trên Cloudflare → chuyển target sang Oracle Tunnel/IP → theo dõi `5xx` và `/api/ready`.
   - Giữ dịch vụ Render ở trạng thái standby tối thiểu **7 ngày** (tắt auto-deploy) để đổi DNS về lại trong dưới 2 phút nếu phát sinh sự cố.

---

## 3. Đối chiếu Đặc tả Bảo mật Khóa cứng với Codebase Slink hiện tại

Đối chiếu từ mã nguồn thực tế trong nhánh `codex/production-release-gate-20261129`:

| Hạng mục trong Đặc tả Khóa cứng | Hiện trạng trong code Slink | Phần cần nâng cấp ở đợt Bảo mật thật |
| :--- | :--- | :--- |
| **Thuật toán mật khẩu (`crypto.scrypt` async + `timingSafeEqual`)** | **Đã có** trong `server/auth.js` (`N=16384, r=8, p=1`, async + `timingSafeEqual` + `DUMMY_PASSWORD_HASH`). | Bổ sung giới hạn đồng thời (semaphore 2–3 lượt băm song song) để tránh bot AI làm nghẽn pool libuv khi spam đăng nhập. |
| **Admin 64 ký tự + 2FA TOTP (Google Authenticator) + Tắt quên MK Super Admin** | Hiện dùng Email OTP 6 số (5 phút, 5 lần thử) cho Admin (`server/platform-admin.js`). | Nâng cấp thêm **TOTP (Google Authenticator)** bắt buộc cho Admin (`super`/`ops`), tắt luồng quên/đặt lại mật khẩu qua email cho `super`, cung cấp công cụ khởi tạo mật khẩu 64 ký tự + secret TOTP sạch. |
| **Session Cookie `HttpOnly` / `Secure` / `SameSite` & Thu hồi tức thì** | **Đã có** DB `sessions` + `revoked_at` (thu hồi tức thì tốt hơn cả JWT), CSRF token, `SameSite=Lax`. | Tách cookie hoặc siết `SameSite=Strict` + idle timeout ngắn (2–4 giờ) riêng cho phiên quản trị/admin nếu chạy cổng riêng, giữ `SameSite=Lax` cho Chủ shop. |
| **Cô lập đa cửa hàng (RLS `NOBYPASSRLS` + UUIDv4)** | **Đã có** role `slink_app` (`NOBYPASSRLS`), `FORCE ROW LEVEL SECURITY` trên bảng cửa hàng, `app.store_id` & `app.user_id` trong `withStore`, UUIDv4 làm khóa chính. | Rà toàn bộ endpoint đảm bảo không log PII/credentials ra console (`req.body`, SĐT, token) và bổ sung `statement_timeout` cứng ở pool `createPool` (`10000` ms). |
| **Atomic Update quota/tồn kho & xác thực Schema input** | **Đã có** `pg_advisory_xact_lock` + SQL nguyên tử cho AI quota, tồn kho, hoàn trả; validate input chi tiết từng route. | Chuẩn hóa schema strict từ chối field thừa trên các payload nhạy cảm (Mass Assignment) tại các route chưa chặn chặt, khóa ngưỡng tiền/tổng từ server 100%. |
| **Thanh toán payOS Webhook (HMAC + Idempotency + Amount check)** | **Đã có** HMAC `timingSafeEqual`, bảng `platform_subscription_transfers` (`reference` UNIQUE), đối chiếu chính xác VND + xử lý `partial`/`review`. | Giữ nguyên và kiểm tra diễn tập với credential payOS thật trước khi bật `SLINK_PAYOS_SUBSCRIPTIONS_ENABLED=true`. |
| **AI Draft-only + `responseSchema` + Magic bytes ảnh + `sharp`** | **Đã có** Draft-only + `responseSchema` trên phiếu nhập + nén ảnh & kiểm tra `sharp` (`limitInputPixels`). | Rà lại **mọi luồng AI** (`ai-order`, `ai-voice`) đều ép `responseSchema` + `maxOutputTokens` + giới hạn ký tự đầu vào; thêm `sharp.concurrency(1)`; bổ sung **Cầu dao tổng AI toàn hệ thống (`global_ai_daily_limit`)** tự ngắt AI Flag và báo động Telegram/Email Admin khi vượt ngưỡng/đột biến. |
| **Cloudflare Origin Protection & Helmet CSP & Body Limit** | **Đã có** `@fastify/helmet` CSP, `@fastify/rate-limit`, `bodyLimit` trong `server/index.js`. | Thêm middleware kiểm tra `SLINK_ORIGIN_SECRET` (`X-SLINK-Origin-Secret`, miễn trừ nội bộ `/api/health` và `/api/ready`) khi cấu hình Cloudflare proxy trực tiếp; khóa `CORS` chặt theo `PUBLIC_ORIGIN`; đặt `requestTimeout` / Gemini timeout cứng `15000` ms. |
| **Backup mã hóa bất biến ngoài Supabase (Cloudflare R2)** | **Đã có** script dump/verify mã hóa AES-256 & diễn tập restore 76 bảng trên PostgreSQL 18 (`scripts/`). | Nối GitHub Actions backup hằng đêm tải thẳng lên **Cloudflare R2** (Object Lock / retention 30 ngày) chi phí 0 đồng ở giai đoạn mở bán. |
