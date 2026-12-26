# Slink vòng 10 · Chốt đêm lưu trú, ngoại lệ đến/về và đối soát

## Đã làm và kiểm được
- **Lưu trú → Chốt ngày lưu trú**: chủ/quản lý có thể xem trước một ngày đã kết thúc theo múi giờ của cơ sở, xem đêm đã ghi/đêm cần ghi, xử lý ngoại lệ rồi chốt. Lần chốt đầu chọn ngày mở đầu, mặc định ngày hôm qua. Sau đó chốt tuần tự, không bỏ qua ngày. Có nút xem ngày tiếp theo và lịch sử 10 ngày chốt mới nhất.
- Đến dự kiến nhưng chưa xử lý, đang ở quá ngày trả, hoặc thiếu thông tin kỳ ở cần đối soát đều làm chặn cả lượt chốt. Hàng chưa đến được xử lý qua đặt phòng hiện có; khách còn ở có thể gia hạn đúng phòng, giữ nguyên giá cố định của kỳ ở, và hệ thống từ chối trùng lịch. Không tự nhận phòng, đổi ngày, hủy, tính phí no-show hay tất toán thay người vận hành.
- Chốt ghi **phí phòng** vào sổ cho đúng ngày, không tạo phiếu thu/chi. Có đêm đã ghi trước thì đếm lại nhưng không chèn trùng. Sổ phòng đã tất toán bị thiếu bút ghi không được tự bổ sung. Chốt lại cùng cơ sở và ngày trả cùng bản đã lưu; các lần ghi đêm thông thường không được bổ sung vào ngày đã khóa nếu xuất hiện sai lệch. Bút phí và dấu chốt cùng giao dịch.
- **Chrome**: một kỳ ở đã ghi 250.000 ₫ và một kỳ 300.000 ₫ chờ chốt. Giao diện chặn khi còn khách không đến và khách quá ngày trả. Sau khi đánh dấu không đến, gia hạn khách đang ở, chốt được 2 đêm phòng **550.000 ₫**: 1 ghi sẵn, 1 ghi mới. Két vẫn **100.000 ₫**, không phát sinh thu. Kiểm lại ngày vẫn là đã chốt.
- **PostgreSQL 18.6**: hai lượt chốt đồng thời cho một ngày cho cùng mã; kiểm từ chối nhảy ngày, không ảnh hưởng cơ sở khác, gia hạn trùng bị chặn và khách đã checkout trước giờ chốt vẫn không bị tính thêm. Chạy kiểm hồi quy đặt phòng và sổ phòng.

## Còn thiếu / chưa xác minh
- Chốt thủ công, chưa có lịch chốt tự động, mở lại ngày, chỉnh sai có phê duyệt, thuế/phụ phí tự động, phí no-show, báo cáo quỹ phòng theo loại hay tích hợp OTA. Không khóa sổ toàn ứng dụng. Bản tóm tắt ngày là ảnh chụp riêng sổ lưu trú tại lúc chốt; tiền thực thu hiển thị riêng theo ngày phát sinh, không biến phí đã ghi thành tiền đã nhận.
- Không tự suy dữ liệu lịch sử thiếu ngày nhận phòng. Trường hợp có dữ liệu thiếu phải đối soát; các ngày trước ngày mở đầu chưa được đánh dấu chốt qua nghiệp vụ này. Chưa kiểm Android hoặc dữ liệu khách sạn đang hoạt động.
- Danh mục giữ đủ 294 ID; chưa commit/push/deploy.

## Áp mã và chạy lại
Patch **tích lũy vòng 1–10**, áp trên checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`, không áp chồng patch cũ.

```sh
git apply --check Slink-workflows-v10-tu-main.patch
git apply Slink-workflows-v10-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/lodging-night-close.test.js
node e2e/lodging-night-close-browser.js  # cần Playwright/Chromium
```
