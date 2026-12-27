# Quản trị Slink (Enterprise SaaS Ops Console)

Trang quản trị nội bộ chạy tách biệt tại `/quan-tri-noi-bo` với cổng đăng nhập riêng `/quan-tri-noi-bo/dang-nhap` (`POST /api/platform/auth/login`), cookie chuyên biệt `slink_admin_session` + `slink_admin_csrf` (`HttpOnly`, `SameSite=Strict`, `Secure` trên production) và cơ chế tự hết hạn khi nhàn rỗi (`SLINK_ADMIN_IDLE_MINUTES`). Sau khi đăng nhập, quản trị viên phải xác thực **Google Authenticator TOTP 2FA** (hoặc OTP email chỉ khi tài khoản chưa kích hoạt TOTP). Trình duyệt cần kết nối máy chủ để dùng trang này.

## Quyền và nghiệp vụ

| Phân hệ | Đã có | Phần cần hoàn tất |
| --- | --- | --- |
| Xác thực & Khóa cứng | Cổng đăng nhập riêng `/quan-tri-noi-bo/dang-nhap`, **Google Authenticator TOTP RFC 6238** (QR SVG nội bộ không CDN, chống replay theo `totp_last_step`, mã hóa AES-256-GCM bằng `SLINK_ADMIN_OTP_SECRET`), tự động chặn OTP email khi đã bật TOTP, chặn "Quên mật khẩu" trên web với Super Admin (`platform_is_super_admin`), `users.token_version` vô hiệu tức thì mọi phiên cũ, giới hạn đồng thời `scrypt` (semaphore), kiểm tra schema nghiêm ngặt bằng `zod` `.strict()`. | Khởi tạo Super Admin trên production với `--generate-password` / `--reset-super-password`, kích hoạt `SLINK_ORIGIN_SECRET`, Telegram alert (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) và R2 off-site backup secrets. |
| Bảo mật & AI Kill-Switch | Tab **Bảo mật & Kill-Switch** (`/api/platform/security-summary`) theo dõi phiên Admin, đăng nhập sai 24h, trạng thái TOTP của từng Admin và công tắc **AI Global Kill-Switch** (`platform_ai_global_usage` + tự tắt `orderAi`/`purchaseAi`/`channelAi` + cảnh báo Telegram khi vượt ngưỡng ngày), nút **Reset AI Kill-Switch**, kiểm tra magic-bytes ảnh (JPEG/PNG/WebP), `sharp.concurrency(1)`, hoàn lượt AI (`platform_ai_release`) khi Gemini lỗi upstream 5xx/429, giới hạn timeout DB (`10s` statement / `15s` query) và cảnh báo 5xx spike. | Cấu hình `SLINK_ALERT_EMAIL` / Telegram thật và xác nhận webhook cảnh báo trên production. |
| Hệ thống và pháp lý | Thông tin pháp danh, ảnh PNG biểu trưng kèm URL xác thực, bốn trang chính sách Markdown/văn bản có phiên bản, banner hẹn giờ, bảo trì chặn ghi cửa hàng. Cấu hình công khai dùng RAM cache TTL 15s (tự xóa khi lưu `settings`) và nút **Xóa cache cấu hình** (`POST /api/platform/cache/clear`). | Điền nội dung pháp lý đã duyệt và URL chứng nhận Bộ Công Thương thật trước khi công bố rộng rãi. |
| Gói và hạn mức | Giá cả kỳ, giá ưu đãi, thời hạn, quyền lợi hiển thị và ẩn/hiện từng gói Pro, Business, ngày thử, hạn mức AI, ngưỡng Global Kill-Switch ngày, công tắc từng luồng AI, chặn xuất sổ kế toán Excel ngoài dùng thử/Pro, và **giới hạn thiết bị đồng bộ theo gói** (`enforceDeviceSyncLimit`, `maxFreeDevices`, `maxProDevices`). | Quyết định thời điểm bật `enforceAiQuota`, `enforceAccountingExport`, `enforceDeviceSyncLimit` và cấu hình gói thương mại chính thức trên production. |
| Cửa hàng và tài khoản | Tìm theo tên, điện thoại, email chủ hoặc mã; lọc gói/trạng thái; **Slide-over Detail Drawer** xem chi tiết store/user/sample/diff sự kiện; khóa/mở, thu hồi phiên (`token_version++`), gia hạn Pro, tặng lượt AI, ngày thử, **Reset Demo** (`is_demo_sandbox = true`) và **Thực thi xóa PII** (`privacy-execute-erasure`). | Đánh dấu sandbox (`is_demo_sandbox = true`) riêng cho tài khoản demo dùng chung trước khi mở thử nghiệm. |
| AI | Sửa hướng dẫn bổ sung, tách `systemInstruction` với dữ liệu thô, model chính/dự phòng, giới hạn token, `responseSchema`, theo dõi lượt/chi phí, đánh dấu đỏ (`Bất thường` / `is_anomalous`), và **Kho mẫu AI** (`/mau-cai-thien-ai`). | Kết nối API khóa Gemini thật và đối soát mức cảnh báo chi phí trên production. |
| Thanh toán và giới thiệu | Ghi tiền gói thủ công, chống ghi trùng mã ngân hàng, CSV, đối soát/hoàn tiền payOS và hủy yêu cầu payOS đang chờ (`POST /api/stores/:storeId/subscription-checkout/cancel`), chống gian lận giới thiệu (`same_device`). | Hoàn thiện xác minh kênh và webhook payOS thật với tài khoản thật trước khi bật tự động (`SLINK_PAYOS_SUBSCRIPTIONS_ENABLED=true`). |
| Bảng điều khiển & Biểu đồ | Số liệu toàn hệ thống, biểu đồ theo ngày trong 14 ngày, bảng chi tiết từng ngày, liên kết đến việc cần xử lý. | Theo dõi dữ liệu thực tế sau khi pilot. |
| Phân quyền và nhật ký | Super Admin và Ops, kiểm tra quyền tại server và DB, `token_version` & 2FA gắn phiên, xác nhận `XAC NHAN`, nhật ký chỉ ghi thêm có `before_value`/`after_value` diff viewer và bộ lọc GMT+7. | Khởi tạo Super Admin đầu tiên qua `platform-admin-bootstrap.js`. |

Ops có thể xem cửa hàng, số liệu, giao dịch gói, thông tin cấu hình được cấp quyền và nhật ký đã lược các thay đổi nhạy cảm. Ops được đề xuất duyệt giới thiệu và tặng tối đa 7 ngày thử mỗi cửa hàng trong 30 ngày. Các hành động khóa, cấp quyền, duyệt thưởng cuối cùng và ghi tiền gói thuộc Super Admin. Khóa ở máy chủ có hiệu lực với yêu cầu mới. Bản đã tải xuống máy ngoại tuyến không thể thu hồi từ xa.

Ứng dụng chặn truy cập trực tiếp vào các bảng quản trị đối với vai trò chạy web. Từng lệnh quản trị kiểm tra vai trò và OTP còn hiệu lực. Thao tác ghi có lý do và mã chống gửi trùng. Nhật ký được giữ khi thay đổi thành công trong cùng giao dịch. Quyền truy cập dữ liệu cửa hàng vẫn dùng vai trò thành viên như trước.

## Kích hoạt khi phát hành

1. Dùng quy trình sao lưu, chạy migration, kiểm tra quyền rồi triển khai mã.
2. Cấu hình riêng trên Render: `SLINK_SUPER_ADMIN_EMAILS` bằng email quản trị đã chốt, `SLINK_ADMIN_OTP_SECRET` bằng bí mật ngẫu nhiên dài ít nhất 32 ký tự, và thông tin dịch vụ gửi email OTP hiện hành. Giữ các khóa Gemini và nhà cung cấp trong bí mật máy chủ.
3. Tại môi trường vận hành có kết nối migration và TLS được bảo vệ, chạy `node scripts/platform-admin-bootstrap.js <email-quản-trị> --generate-password`. Công cụ cấp quyền lần đầu và sinh mật khẩu dài ngẫu nhiên 64 ký tự (hoặc `--reset-super-password <email>` để xoay vòng mật khẩu + thu hồi phiên).
4. Đăng nhập tại `/quan-tri-noi-bo/dang-nhap`, quét mã QR trong ứng dụng **Google Authenticator** để bật TOTP 2FA bắt buộc.

## Nghiệm thu

Bộ máy chủ đạt **145/145** (`npm test`, 0 fail, 0 skipped), cụm 7 bộ kiểm thử nền tảng & bảo mật Playwright (`SLINK_ADMIN_BROWSER_TEST=true`) đạt **10/10** tại `390×844` và `1440×900`, `node e2e/commercial-responsive.js` đạt PASS, `corepack pnpm audit --prod` 0 high/critical. PostgreSQL 18 local diễn tập đầy đủ migration tới `20261201160000_security_hardening_totp_killswitch.sql`, vai trò `slink_migrator`/`slink_app`, sao lưu mã hóa và khôi phục đối chiếu từng dòng **77/77 bảng public**. Các biến Cloudflare Tunnel (`SLINK_ORIGIN_SECRET`), Telegram webhook và Cloudflare R2 trên production vẫn chờ cấu hình secret khi triển khai hạ tầng.

## Bảng giá và đối chiếu tiền gói

- Vào **Gói dịch vụ** bằng tài khoản Super Admin, mở gói, nhập giá cả kỳ và giá ưu đãi nếu có. Chọn **Thông tin gói và quyền lợi** để chỉnh tên, thời hạn và nội dung giới thiệu. Mở **Dùng thử và giới hạn sử dụng** để đặt hạn mức. Chọn **Lưu bảng giá**, ghi lý do, xác nhận rồi kiểm tra lại tại `/goi-slink`. Mô tả quyền lợi chỉ là nội dung giới thiệu. Quyền sử dụng phụ thuộc vào các quy tắc trên máy chủ.
- Tại **Duyệt VietQR**, đối chiếu cửa hàng, hạng gói, kỳ hạn, nội dung chuyển khoản và số tiền thực nhận trên sao kê trước khi duyệt. Mã QR và yêu cầu đang chờ chưa chứng minh tiền đã về. Một lần duyệt hợp lệ tạo một phiếu thu và gia hạn theo tháng lịch.
- **Tổng quan** hiển thị tổng tiền gói sau hoàn và biểu đồ 14 ngày. **Doanh thu gói** tách số thu, tiền hoàn gắn với phiếu thu và chi phí hạ tầng theo tháng Việt Nam. Đối chiếu cùng kỳ và cùng cách tính. Khoản chờ duyệt chưa được tính vào tiền thu. Hạn tặng không tạo doanh thu. Khi có sai khác, tra lại **Thanh toán** và sao kê trước khi ghi bổ sung.
- Điện thoại có nút tìm nhanh và nút mở danh mục ở đầu trang. Trong danh mục có trạng thái xác thực, làm mới và đăng xuất.

## Thu tiền gói qua payOS

Chủ cửa hàng mở **Cài đặt → Gói Slink**, chọn chu kỳ và kiểm tra số tiền. Slink giữ mã yêu cầu và giá báo trước khi gọi nhà cung cấp. Nếu mất phản hồi tạo link, hệ thống tìm lại mã đã gửi. Trang trình duyệt quay về chỉ báo trạng thái lấy từ máy chủ. Webhook đã xác thực, khớp mã link và tổng tiền mới gia hạn gói. Khoản thiếu được cộng theo mã tham chiếu; khoản thừa được đưa vào Đối soát payOS. Mỗi mã chuyển khoản ghi một lần. Khi có ưu đãi giới thiệu, kiểm tra số tiền của payOS. Mã khuyến mãi VietQR được tính riêng.

Cấu hình kênh riêng qua `SLINK_PAYOS_CLIENT_ID`, `SLINK_PAYOS_API_KEY`, `SLINK_PAYOS_CHECKSUM_KEY` và `PUBLIC_ORIGIN` HTTPS. Đăng ký URL nhận webhook `/api/webhooks/payos-subscriptions`. Mặc định tắt tạo link qua `SLINK_PAYOS_SUBSCRIPTIONS_ENABLED`; webhook vẫn tiếp nhận giao dịch đang dở nếu khóa kênh còn cấu hình. Chỉ bật tạo link sau khi thử kênh đã được cấp quyền. [Tài liệu API payOS](https://payos.vn/docs/api/).

## Ghi hoàn tiền và xử lý yêu cầu dữ liệu

- **Thanh toán → Ghi khoản đã hoàn** ghi theo sao kê chuyển tiền đi và trừ khỏi tiền gói. **Đối soát payOS → Ghi khoản đã hoàn** trả phần thừa hoặc khoản chưa được ghi doanh thu. Số tiền hoàn không vượt số còn có thể hoàn. Khi hoàn đủ tiền gói, có thể khôi phục hạn Pro trước lần thu nếu chưa có thay đổi thời hạn sau đó và có mốc đối chiếu. Cần đối chiếu và thực hiện chuyển trả bên ngoài trước khi ghi nhận.
- **Cài đặt → Dữ liệu & sao lưu → Yêu cầu dữ liệu** nhận yêu cầu truy cập hồ sơ, xóa dữ liệu tài khoản hoặc xóa dữ liệu cửa hàng từ chủ đã xác minh. Người gửi theo dõi, bổ sung hoặc rút trước khi duyệt. Super Admin cần OTP và phải kiểm tra lại quyền chủ khi duyệt/xác nhận đã xử lý yêu cầu cửa hàng. Hồ sơ tài khoản JSON chỉ tải được sau duyệt, chỉ bằng tài khoản gửi yêu cầu; gồm tài khoản và tư cách thành viên, không phải kho xuất toàn bộ dữ liệu Slink. Trạng thái đã xử lý yêu cầu phản hồi và mã hồ sơ. Phần này không thực hiện xóa hàng loạt từ giao diện.
