# Slink vòng 12 · Giao việc, dọn lại, kiểm và bàn giao buồng

## Đã làm và kiểm được
- Checkout hoặc chuyển khách sang phòng khác tự tạo một việc dọn cho phòng vừa bàn giao. Chủ/quản lý có thể ghi nhận buồng trống cần dọn hoặc đưa buồng bẩn tồn từ trước vào hàng đợi. Một buồng chỉ có một việc chưa hoàn tất. Không tạo việc dọn buồng trống nếu còn khách ở.
- Chủ/quản lý giao việc cho người đang hoạt động. Nhân viên được giao mở **Lưu trú → Việc dọn buồng** và chỉ thấy việc của mình, không thấy đặt phòng hoặc sổ khách; chỉ có quyền báo dọn xong. Chủ/quản lý có thể báo thay và hệ thống lưu ai thực hiện. Người quản lý lọc được theo ngày tạo (múi giờ cơ sở) và người nhận việc.
- Sau khi báo xong, trạng thái **chờ kiểm**, buồng vẫn là **cần dọn** trên lịch và không thể nhận khách. Quản lý có thể yêu cầu dọn lại với lý do, hoặc xác nhận đạt để mở lại buồng. Hai lần kiểm đồng thời không mở buồng hai lần. Không thể đổi thủ công từ bẩn sang sạch để bỏ qua kiểm. Nếu có khóa kỹ thuật, việc tạm không xử lý; mở lại dưới trạng thái cần dọn giữ nguyên việc cũ.
- **Chrome với hai tài khoản**: khách trả H101 sinh việc; chủ giao, nhân viên báo xong và chỉ thấy H101. Chủ yêu cầu dọn lại, nhân viên nhận ghi chú rồi báo lại. Khi kiểm đạt, H101 mới tiếp nhận được khách kế tiếp. H102 chưa giao không xuất hiện trong tài khoản nhân viên. Quản lý lọc theo ngày và người dọn. Kiểm hồi quy chuyển phòng và chốt ngày.
- **PostgreSQL 18.6**: kiểm từ chối nhân viên mở sổ khách, xem việc không giao hoặc kiểm buồng; kiểm cô lập hàng ở lớp dữ liệu, phiên bản cũ bị chặn; sau một lần kiểm đạt chỉ tiếp nhận được đúng quy trình. Lịch sử có đủ giao, báo xong, yêu cầu dọn lại, báo lại và kiểm đạt.

## Còn thiếu / chưa xác minh
- Chưa có vai trò housekeeping chuyên dụng (luồng dùng vai trò nhân viên sẵn có trong cơ sở), phân tầng, lịch theo ca, checklist chi tiết, ảnh kiểm buồng, thông báo đẩy hoặc giao hàng loạt. Chưa có luồng dọn khi khách đang ở. Lịch sử giao diện hiển thị việc đã kiểm trong 24 giờ gần đây; chưa có xuất báo cáo dài hạn.
- Chưa kiểm Android hoặc dữ liệu cơ sở đang vận hành. Chưa commit/push/deploy; giữ đủ 294 ID của danh mục.

## Áp mã và chạy lại
Patch **tích lũy vòng 1–12**, áp trên checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`, không áp chồng patch cũ.

```sh
git apply --check Slink-workflows-v12-tu-main.patch
git apply Slink-workflows-v12-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/lodging-housekeeping.test.js
node e2e/lodging-housekeeping-browser.js  # cần Playwright/Chromium
```
