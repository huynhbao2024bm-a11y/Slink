# Bàn giao Slink ngày 30/11/2026

## Trạng thái khi dừng

Người dùng yêu cầu **tạm dừng và bàn giao**. Mục tiêu triển khai đã chuyển sang trạng thái **paused**. Công việc sau khi được tiếp tục là hoàn thiện các mục đã nêu trong đặc tả quản trị, kiểm thử cục bộ rồi gửi báo cáo cho người dùng duyệt trước khi đẩy. Trong đợt này chưa đẩy nhánh, mở PR, gộp mã, triển khai Render, phát hành APK hay thay đổi dữ liệu Supabase production.

- Thư mục đang làm là `D:\Slink\.local-data\codex-release-gate-20261129`, nhánh `codex/production-release-gate-20261129`. HEAD `bbc50c4`, đi trước `origin/main` 7 commit tại lúc bàn giao. Lần đối chiếu trước khi dừng xác nhận GitHub `main` là `64fc74ba62370051bc90cd853b29efcc81a91a08`. Kiểm tra lại đầu nhánh và Render khi tiếp tục.
- Hai checkout cũ `D:\Slink` và `C:\Users\Serea\.codex\worktrees\dashboard-simplification\Slink` có công việc riêng. Tiếp tục trong đúng worktree nêu trên. Giữ phần AoLinks độc lập.
- Phần kho mẫu AI nằm trong **thay đổi chưa commit** ở worktree. Giữ nguyên các tệp mới và phần sửa đang có. File bàn giao này cũng nằm cục bộ.
- Tài khoản Super Admin đầu tiên đã được người dùng chọn trong chat. Công cụ khởi tạo có sẵn, chưa kích hoạt tài khoản trên production và chưa gửi OTP thật. Dùng địa chỉ đã chốt qua cấu hình máy chủ, giữ bí mật và thông tin đăng nhập ngoài mã nguồn.

## Commit đã lưu cục bộ

| Commit | Phạm vi |
| --- | --- |
| `e2bf721` | Quy trình phát hành có cổng sao lưu, migration, kiểm tra quyền và readiness trước/sau triển khai đúng phiên bản. |
| `9a52a27` | Diễn tập khôi phục bằng PostgreSQL 18 trong cơ sở dữ liệu thử riêng, có thể chạy từ worktree. |
| `25708d7` | Trang quản trị nội bộ, Super Admin và Ops, OTP email, nhật ký, cấu hình pháp lý/bảo trì/banner, gói và hạn mức, quản lý cửa hàng/tài khoản, số liệu và giới thiệu. |
| `e8f1f94` | Đánh giá mức sẵn sàng production, các cổng nghiệm thu và lộ trình đến pilot. |
| `7737daa` | Cấp hoặc thu hồi quyền quản trị có giới hạn email. Thanh toán phí Slink qua payOS với phục hồi yêu cầu, xử lý đủ/thiếu/thừa và chống ghi trùng. |
| `e8946ef` | Ghi nhận tiền gói đã hoàn, tổng thu sau hoàn, yêu cầu quyền dữ liệu, tải hồ sơ tài khoản đã duyệt và chính sách Markdown. |
| `bbc50c4` | Lưu nguồn giới thiệu khi tạo cửa hàng qua email hoặc Google. Công tắc tùy chọn giới hạn sổ kế toán Excel theo gói, vẫn giữ xuất CSV và quyền nghiệp vụ cơ bản. |

## Kho mẫu AI đang làm

Đặc tả gốc yêu cầu chủ cửa hàng cung cấp cặp nội dung đã bỏ thông tin riêng và kết quả đã chỉnh đúng, Super Admin duyệt mẫu rồi xuất JSONL. Mã hiện tại bổ sung một luồng tự nguyện trong **Cài đặt → Dữ liệu & sao lưu → Mẫu cải thiện AI**. Chủ cửa hàng đã xác minh có thể gửi nội dung mẫu cho tin nhắn, phiếu nhập hoặc lời nói. Phiếu nhập nhận thêm một ảnh người gửi đã che thông tin riêng. Kết quả là các dòng mặt hàng có số lượng, đơn vị, giá và tổng tiền khi có. Ảnh được nén trên trình duyệt và mã hóa lại trên máy chủ để bỏ siêu dữ liệu. Bộ lọc phát hiện một số dạng thông tin liên hệ và mã định danh. Việc bỏ thông tin nằm trong ảnh hoặc tên riêng vẫn cần người gửi và người duyệt kiểm tra.

Nơi quản trị dùng tab **Mẫu AI** để mở nội dung, duyệt hoặc loại. Chỉ Super Admin đã qua OTP được xem và xuất JSONL. Bản xuất có loại tác vụ, đầu vào, đầu ra và không kèm tài khoản/cửa hàng. Bản xuất chia phần theo con trỏ và ghi nhật ký tải. Chủ cửa hàng có thể rút mẫu kể cả khi công tắc nhận mẫu đã tắt. Khi rút hoặc loại, nội dung được bỏ khỏi kho đang chạy. Các tệp đã tải và các bản sao lưu cũ cần quy trình xử lý riêng. Công tắc nhận mẫu mặc định tắt. Luồng hiện tại là gửi chủ động từ Cài đặt, chưa tự điền từ kết quả của từng màn AI và chưa tự che chữ trên ảnh.

| Tệp | Vai trò |
| --- | --- |
| `server/migrations/20261201140000_platform_ai_samples.sql` | Kho mẫu, quyền chủ, trạng thái, rút mẫu, xuất phân trang, nhật ký tải. |
| `server/platform-ai-samples.js`, `server/platform-admin.js`, `server/platform-config.js`, `server/index.js` | Đường dẫn, kiểm tra dữ liệu/ảnh, quyền, OTP, công tắc và readiness. |
| `server/migrate.js`, `server/pglite-runtime.js`, `server/pglite-test-pool.js`, `server/migrations/20261130120000_platform_admin.sql` | Quyền gọi hàm và nối thao tác vào cơ chế quản trị cần OTP. Migration quản trị gốc được chỉnh trong chuỗi cục bộ chưa phát hành. |
| `admin/ai-samples.html`, `admin/ai-samples.js`, `admin/admin.html`, `admin/admin.js`, `admin/admin.css`, `client/settings.js` | Màn chủ cửa hàng, duyệt, tải JSONL và đường dẫn trong Cài đặt. |
| `server/test/platform-ai-samples.test.js` | Bài tích hợp chạy trên cơ sở dữ liệu thử mới. |

### Bằng chứng đã có

| Phạm vi | Kết quả |
| --- | --- |
| Tới `bbc50c4` | Bộ máy chủ **139/139**. Playwright kiểm tra liên kết đăng ký có điền sẵn mã ở 390×844. Các lượt trước đã thử trang quản trị ở 390×844 và 1440×900. |
| Khôi phục tới `bbc50c4` | PostgreSQL 18 phục hồi và đối chiếu **74 bảng dữ liệu thử**, sequence, sổ nghiệp vụ và nhật ký. Tài khoản thử đăng nhập được trên bản khôi phục. Database tạm đã dọn. |
| Kho mẫu AI đang dở | `node --test server/test/platform-ai-samples.test.js` đạt **1/1**. Bài này kiểm tra quyền chủ và chéo cửa hàng, CSRF, công tắc, đồng ý, loại liên hệ rõ ràng, bỏ siêu dữ liệu ảnh, gửi lại, OTP và quyền Super Admin, duyệt, xuất và loại nội dung khi rút. Các tệp JavaScript chính qua kiểm tra cú pháp. |
| Chưa chạy cho kho mẫu AI | Luồng trình duyệt gửi → duyệt → tải → rút và xuất nhiều phần. Chưa chạy lại bộ kiểm thử toàn bộ hoặc PostgreSQL native sau thêm kho mẫu. Chưa có thử nghiệm dữ liệu thật hay phát hành. |

Nhật ký kiểm thử trên máy nằm tại `D:\Slink\.local-data\platform-referral-full-test.log`, `D:\Slink\.local-data\platform-referral-native-test.log` và `D:\Slink\.local-data\platform-ai-samples-test.log`.

### Tiếp tục từ đây

1. Kiểm tra ảnh lỗi có thể bỏ ngay, thao tác gửi lại sau mất phản hồi, luồng chủ cửa hàng và Super Admin ở kích thước nhỏ/lớn. Xác minh tải JSONL nhiều phần và hành vi khi mẫu bị rút giữa các lần xuất. Xem lại khả năng rút mẫu khi người gửi không còn là chủ, thời hạn lưu, phạm vi ảnh được nhận và xử lý các bản xuất cũ trước khi bật công tắc.
2. Chạy lại `pnpm test` và `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\postgres-native-acceptance.ps1 -IncludeBackupRestore -LocalStateRoot D:\Slink` trên PostgreSQL 18 cục bộ. Thêm bằng chứng vào `docs/PLATFORM_ADMIN.md` và `docs/DELIVERY_ROADMAP.md`, rà diff rồi lưu commit nếu đạt.
3. Tiếp tục các mục quản trị còn thiếu. **Reset demo** chỉ chạy cho kho thử cô lập đã nhận diện được tại DB và dùng được bởi Ops lẫn Super Admin. **Xóa dữ liệu** cần thực thi sau khi duyệt phạm vi và kiểm tra giữ chứng từ, backup, nhà xử lý và thiết bị. **Hạ cấp đồng bộ** cần định danh thiết bị và vẫn nhận giao dịch đã lưu khi gói còn quyền. **Giới thiệu và thanh toán** còn cần ưu đãi với checkout tự động, đối chiếu thiết bị trong kiểm tra gian lận, quy trình gia hạn/hủy và thực hiện hoàn bên ngoài. Rà đủ từng mục trong đặc tả, bao gồm điều khiển cấu hình khi có bộ đệm, báo tần suất gọi AI bất thường và quyền Ops. Cấu hình cục bộ đang đọc từ database, nên chưa có bộ đệm cấu hình riêng cần xóa.
4. Sau nghiệm thu cục bộ, báo cáo phần đạt, phần còn phụ thuộc và diff dự định gửi. Chờ người dùng duyệt trước khi đẩy. Kích hoạt tài khoản, gửi OTP thật, bật payOS và triển khai production là các bước có phạm vi riêng sau đó.

## Trạng thái sẵn sàng production

Mức đã đánh giá là **demo có kiểm soát và chuẩn bị pilot với dữ liệu thử**. Phần giao dịch, kho, thu chi, công nợ và phân quyền đã có kiểm thử cục bộ, nhưng vẫn cần nghiệm thu cùng một bộ số trên môi trường tương đương production. Thử gửi lại khi mất phản hồi, hai thiết bị bán cùng lúc, cập nhật APK còn giao dịch chờ, chốt quỹ và đối chiếu tồn/công nợ. Người dùng đã miễn thử thiết bị vật lý trong đợt này. Ghi riêng bằng chứng web, giả lập Android và iOS nếu công bố hỗ trợ.

- **Phát hành và khôi phục:** thử staging từ schema đang chạy, khôi phục bản sao production thật trong môi trường cô lập, đo mức dữ liệu có thể mất và thời gian phục hồi. Backup production đã có báo cáo thành công ở lần rà trước, còn thiếu lần khôi phục archive đó. GitHub có hai kiểm tra bắt buộc, workflow mới chưa chạy từ xa. Kiểm tra lại Render Auto-Deploy, health check và quyền deploy trước phát hành.
- **Vận hành:** diễn tập cảnh báo tới người xử lý, thu hồi quyền, OTP thật, khôi phục quyền quản trị và giám sát kho/quỹ/webhook. Ping định kỳ không thay thế các bằng chứng này. Các kết nối bên ngoài chỉ mở sau khi được cấp quyền và thử đầu-cuối.
- **Thương mại và dữ liệu:** chốt chủ thể cung cấp, điều khoản/Privacy/DPA, chính sách thanh toán và hỗ trợ. Bản dự thảo pháp lý ở nhánh riêng `codex/legal-pwa-20261129`, commit `ca35c7d`. Chủ thể kinh doanh chưa được cung cấp. Khảo sát một cửa hàng pilot, đối chiếu số thực tế rồi mới quyết định mở rộng. Giữ trọng tâm thu chi, công nợ và kho.
- **Kênh phát hành:** Android công khai đã ghi nhận ở bản 0.10.0 tại lần rà trước. Microsoft Store ở bước **In certification** theo ảnh cuối cùng của người dùng. Kiểm tra lại cả hai kênh trước khi báo đã phát hành.

## Tài liệu gốc

- `docs/PROJECT_MANDATE.md`, `docs/BUILD_CHARTER.md`, `docs/PRODUCT.md` ghi phạm vi và điều kiện hoàn thành.
- `docs/PLATFORM_ADMIN.md`, `docs/DELIVERY_ROADMAP.md`, `docs/PRODUCTION_ASSESSMENT_20261130.md` ghi chi tiết và bằng chứng theo mốc. Các nhận định lịch sử cần đọc theo thời điểm.
- Đặc tả quản trị 7 phân hệ do người dùng cung cấp nằm ở `C:\Users\Serea\Downloads\c_t_to_n_b_ch_c_n_ng_v_quy_n_h_n_t_i_kho_n_admin_slink.md`. Dùng tài liệu đó để đối chiếu từng yêu cầu trước khi kết luận hoàn thành.
