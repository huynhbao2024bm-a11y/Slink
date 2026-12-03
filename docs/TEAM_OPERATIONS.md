# Tổ chức mã nguồn và bàn giao vận hành

## Bản đồ repo

| Phạm vi | Vị trí |
| --- | --- |
| Web và API | `client/`, `admin/`, `server/` |
| Android | `android/`, `scripts/android-*` |
| Dữ liệu và kiểm thử | `server/migrations/`, `server/test/`, `e2e/` |
| Phát hành và hạ tầng | `.github/workflows/`, `deploy/`, `docs/DEPLOYMENT.md` |
| Tài liệu và thiết kế | `docs/README.md`, `design-system/`, `pitch/` |

Các tệp JavaScript ở thư mục gốc hiện được web, PWA hoặc máy chủ tham chiếu trực tiếp. Mỗi lần chuyển vị trí cần kiểm tra đường tải, service worker và Android trên cùng một PR. Dùng worktree từ `origin/main` cho thay đổi mới. Kiểm kê branch/worktree cũ theo ba trạng thái đã gộp, có công việc đang làm và cần lưu trữ trước khi dọn.

## Quy trình đội

- Chủ repo quản lý quyền cấp theo vai trò. Người phát triển dùng nhánh và PR. Người duyệt độc lập xác nhận thay đổi. Người vận hành được giao quyền phát hành và xử lý sự cố. Khi đổi người, rà quyền GitHub, Render, Supabase, Cloudflare và kênh ký/phát APK.
- Giữ hai kiểm tra bắt buộc trên `main`. Khi đã có người duyệt độc lập, yêu cầu ít nhất một phê duyệt và xử lý hết trao đổi trước khi merge. Chốt chủ sở hữu thật cho từng vùng mã trước khi thêm CODEOWNERS bắt buộc.
- Phát hành theo thứ tự sao lưu đã xác minh, migration, kiểm tra quyền và schema, deploy đúng SHA, kiểm thử sau deploy. Ghi SHA, phiên bản APK, mã bản sao, migration, mã deploy, người thực hiện và trạng thái.
- Bàn giao theo mốc gồm nhánh/SHA, thay đổi chưa commit, môi trường đang chạy, nơi quản lý cấu hình, bằng chứng kiểm thử, việc đang chặn và người tiếp nhận. Giữ dữ liệu khách, thông tin quyền và thông tin nhạy cảm trong kho nội bộ được phân quyền.

## Khi phát hiện bí mật đã công khai

1. Xác định nhà cung cấp, loại khóa, nơi sử dụng và thời gian phơi lộ. Thu hồi hoặc xoay khóa ngay theo mức độ ảnh hưởng. Với khóa đang phục vụ người dùng, đưa khóa thay thế vào đúng môi trường, kiểm tra luồng thật rồi tắt khóa cũ sớm nhất có thể. Nếu đang có dấu hiệu bị sử dụng trái phép, ưu tiên thu hồi ngay.
2. Rà lịch sử Git, nhánh, tag, PR, Actions, APK và tệp phát hành. Phân biệt khóa bí mật với chứng chỉ CA công khai, khóa SSH công khai và cấu hình Firebase phía trình duyệt. Kiểm tra nhật ký nhà cung cấp. Chuyển riêng tư chỉ hạn chế truy cập về sau. Điều phối mọi thao tác viết lại lịch sử vì ảnh hưởng clone, PR, CI và commit đã bàn giao.
3. Dùng GitHub Environment hoặc kho bí mật của máy chủ cho từng môi trường. Lưu tên biến, mục đích, người phụ trách và ngày xoay trong danh mục nội bộ. Giữ giá trị khóa ngoài tài liệu và đầu ra kiểm thử.

## Chuyển mã nguồn sang riêng tư

1. Chọn kênh tải công khai độc lập cho APK đã ký và manifest cập nhật. Cả endpoint tải APK và APK đang lưu hành hiện trỏ vào GitHub Releases của repo này. Duy trì đường cập nhật cho bản cũ bằng cách tiếp tục phục vụ địa chỉ mà bản cũ biết đến, hoặc thông báo cập nhật thủ công nếu phải ngắt địa chỉ ngay.
2. Thử tải không đăng nhập, nâng cấp từ APK công khai, chữ ký, checksum, versionCode và khả năng quay lại đường tải đã xác minh. Rà quyền Render/GitHub Actions, quyền truy cập container và giới hạn kiểm tra bắt buộc của gói GitHub đối với repo riêng tư.
3. Chuyển quyền hiển thị sau khi người vận hành chốt cách phục vụ APK cũ. Xác minh từ phiên đăng xuất, kiểm tra Render và lại kiểm tra web tải APK. Chuyển tổ chức GitHub là thay đổi riêng, cần tên tổ chức, quyền nhận repo và người quản trị dự phòng.
