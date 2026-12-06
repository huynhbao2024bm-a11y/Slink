# Slink vòng 8 · Xử lý món đã chế biến và hao hụt tại bàn

## Đã làm và kiểm được
- Chủ/quản lý có quyền hủy/trả có thể **làm lại hoặc hủy toàn bộ dòng món chưa thu tiền** khi món đang làm, đã xong hoặc đã phục vụ. Ghi lý do bắt buộc và xác nhận có hay không có hao hụt. Hủy bỏ dòng khỏi số phải thu. Làm lại gửi chính dòng đó về hàng đợi bar/bếp, tăng lượt xử lý nhưng không tăng số lượng, không nhân đôi tiền món. Phản hồi cập nhật từ lượt chế biến cũ không được áp vào lượt làm lại.
- Người có thêm quyền sửa hàng hóa có thể lấy định lượng đã giữ (bao gồm topping có công thức), chọn kho, chỉnh lượng thực tế đã bỏ và bỏ qua thành phần còn dùng được. Chỉ ghi lượng có trong công thức, tối đa theo số phần của dòng và tối đa 20 loại nguyên liệu mỗi phiếu. Phiếu hao hụt và thay đổi hàng đợi ghi cùng giao dịch, đối chiếu được qua mã phiếu, lịch sử xử lý và thẻ kho. Nếu thiếu tồn hoặc phiên bàn đã thay đổi, không ghi một phần.
- Trình duyệt với dữ liệu thử: gọi hai món tổng 70.000 ₫, làm lại một món và bỏ 75 mL, hủy món kia và bỏ 150 mL. Trước thu tiền kho sữa 1,000 → 0,925 → 0,775 L, két 100.000 ₫ và không có đơn/doanh thu. Sau khi bar hoàn tất lại món còn lại, chỉ có một hóa đơn 30.000 ₫, két 130.000 ₫, kho còn 0,675 L (thêm 100 mL theo công thức ly bán). Hai phiếu hao hụt vẫn riêng và không tạo doanh thu.
- PostgreSQL 18.6: kiểm thiếu tồn thì phiếu/thay đổi dòng cùng bị chặn, gửi lại trên kết quả cũ không tạo phiếu thứ hai, chặn chọn vượt định lượng, không hao hụt thì không trừ kho, chặn bỏ dòng đã thu một phần, chặn thu ngân gọi xử lý. Dòng đã hủy không được tính vào đơn. Chạy đối chứng với luồng tùy chỉnh món đang có.

## Còn thiếu / chưa xác minh
- Chưa hoàn tiền hoặc hủy phần đã thu, chưa chọn một số phần trong cùng một dòng để làm lại/hủy. Không có tự động ghi kho đối với hàng không có công thức, tồn theo lô/serial hoặc lượng vượt công thức; hao hụt nằm ngoài phạm vi này dùng phiếu thủ công độc lập. Chưa có giảm giá/món tặng trong luồng, tự tính chi phí hao hụt/hàng tái chế hoặc hoàn kho nguyên liệu.
- Hàng đợi bar/bếp trên app có trạng thái làm lại và lịch sử hủy, chưa có vé hủy in hoặc đồng bộ máy bếp ngoài, chưa kiểm Android hay cửa hàng đang vận hành. Patch chưa commit, push hoặc deploy.
- Giữ đủ 294 ID, không đổi kết quả các vòng trước, chỉ bổ sung nhận định có phạm vi.

## Áp mã và chạy lại
Patch **tích lũy vòng 1–8**, áp trên checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`, không áp chồng patch cũ.

```sh
git apply --check Slink-workflows-v8-tu-main.patch
git apply Slink-workflows-v8-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/dining-remedy.test.js
node e2e/dining-remedy-browser.js  # cần Playwright/Chromium
```
