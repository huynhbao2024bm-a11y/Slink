# Tổ chức mã nguồn và bàn giao vận hành

## Bản đồ repo

| Phạm vi | Vị trí |
| --- | --- |
| Web và API | `client/`, `admin/`, `server/` |
| Android | `android/`, `scripts/android-*` |
| Dữ liệu và kiểm thử | `server/migrations/`, `server/test/`, `e2e/` |
| Phát hành và hạ tầng | `.github/workflows/`, `deploy/`, `docs/DEPLOYMENT.md` |
| Tài liệu và thiết kế | `docs/README.md`, `design-system/`, `pitch/` |

[Danh sách tài nguyên công khai](../../server/public-assets.js) giữ đường dẫn ổn định khi di chuyển mã nguồn. Đối chiếu thứ tự tải trong `index.html`, chạy `pnpm prod:preflight` và `node scripts/android-assets.js` trước khi bàn giao thay đổi giao diện dùng chung. Dùng worktree từ `origin/main` cho thay đổi mới. Kiểm kê branch/worktree cũ theo ba trạng thái đã gộp, có công việc đang làm và cần lưu trữ trước khi dọn.

## Quy trình đội

- Chủ repo quản lý quyền cấp theo vai trò. Người phát triển dùng nhánh và PR. Người duyệt độc lập xác nhận thay đổi. Người vận hành được giao quyền phát hành và xử lý sự cố. Khi đổi người, rà quyền GitHub, Render, Supabase, Cloudflare và kênh ký/phát APK.
- Giữ hai kiểm tra bắt buộc trên `main`. Khi đã có người duyệt độc lập, yêu cầu ít nhất một phê duyệt và xử lý hết trao đổi trước khi merge. Chốt chủ sở hữu thật cho từng vùng mã trước khi thêm CODEOWNERS bắt buộc.
- Phát hành theo thứ tự sao lưu đã xác minh, migration, kiểm tra quyền và schema, deploy đúng SHA, kiểm thử sau deploy. Ghi SHA, phiên bản APK, mã bản sao, migration, mã deploy, người thực hiện và trạng thái.
- Bàn giao theo mốc gồm nhánh/SHA, thay đổi chưa commit, môi trường đang chạy, nơi quản lý cấu hình, bằng chứng kiểm thử, việc đang chặn và người tiếp nhận. Giữ dữ liệu khách, thông tin quyền và thông tin nhạy cảm trong kho nội bộ được phân quyền.

## Khi phát hiện bí mật đã công khai

1. Xác định nhà cung cấp, loại khóa, nơi sử dụng và thời gian phơi lộ. Thu hồi hoặc xoay khóa ngay theo mức độ ảnh hưởng. Với khóa đang phục vụ người dùng, đưa khóa thay thế vào đúng môi trường, kiểm tra luồng thật rồi tắt khóa cũ sớm nhất có thể. Nếu đang có dấu hiệu bị sử dụng trái phép, ưu tiên thu hồi ngay.
2. Rà lịch sử Git, nhánh, tag, PR, Actions, APK và tệp phát hành. Phân biệt khóa bí mật với chứng chỉ CA công khai, khóa SSH công khai và cấu hình Firebase phía trình duyệt. Kiểm tra nhật ký nhà cung cấp. Chuyển riêng tư chỉ hạn chế truy cập về sau. Điều phối mọi thao tác viết lại lịch sử vì ảnh hưởng clone, PR, CI và commit đã bàn giao.
3. Dùng GitHub Environment hoặc kho bí mật của máy chủ cho từng môi trường. Lưu tên biến, mục đích, người phụ trách và ngày xoay trong danh mục nội bộ. Giữ giá trị khóa ngoài tài liệu và đầu ra kiểm thử.

## Mã nguồn công khai và bàn giao nội bộ

Repo công khai chứa mã, cấu hình mẫu, hướng dẫn đóng góp và bản phát hành đã duyệt. Tài liệu bàn giao đã điền, chi tiết hạ tầng, danh sách người có quyền và báo cáo điều tra được đặt trong nơi lưu nội bộ. Dùng [mẫu bàn giao](HANDOFF_TEMPLATE.md) và [kênh báo cáo bảo mật](../../SECURITY.md).

Workflow PR chạy bằng quyền đọc, kiểm tra tệp riêng bị đưa vào Git và dò khóa trong commit mới. Chỉ chạy thao tác cơ sở dữ liệu hoặc phát hành production từ `main` với môi trường GitHub được bảo vệ. Mọi PR từ bên ngoài cần được duyệt trước khi cấp quyền ghi hoặc dùng bí mật.

APK và manifest cập nhật public tiếp tục dùng GitHub Releases. Khi đổi kênh phân phối, thử cập nhật từ APK đang lưu hành và xác minh bản ký, checksum và đường tải từ phiên chưa đăng nhập.
