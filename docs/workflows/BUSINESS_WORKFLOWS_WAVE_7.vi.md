# Slink vòng 7 · Cụm tùy chỉnh món, từ cấu hình đến trả tiền

## Đã làm và kiểm được
- **Phục vụ bàn → Cấu hình kích cỡ, đường/đá và topping**. Người có quyền chỉnh hàng hóa chọn SKU món gốc và tạo nhóm. Kích cỡ bắt buộc chọn đúng một SKU thật; SKU có giá và công thức riêng. Nhóm chọn một có thể bắt buộc (ví dụ đường, đá) và có thể chỉ là lưu ý cho bar. Nhóm chọn nhiều chặn vượt giới hạn tối thiểu/tối đa và lấy giá, định lượng theo từng SKU topping.
- Trên một dòng món, lựa chọn áp dụng cho tất cả phần của dòng. Khi mỗi ly khác nhau, tạo hai dòng riêng dù cùng SKU. Phiếu bar/bếp và lịch sử hóa đơn bàn giữ tên kích cỡ, lựa chọn và ghi chú đã đặt. Thay cấu hình không đổi món đã ghi; yêu cầu nhập mới theo phiên bản cũ bị từ chối. Một SKU có cấu hình không được lồng làm topping/kích cỡ của món khác; kích cỡ bằng chính SKU gốc vẫn hợp lệ.
- Tách hóa đơn theo số phần: mỗi phần mang đúng topping, tiền, công thức. Chứng từ POS dùng các SKU thật, mỗi topping được thêm đúng số phần và giá. Lịch sử bàn giữ liên kết lựa chọn; hóa đơn POS không nhóm in topping dưới từng ly. Không thể bỏ topping khỏi payload thu tiền để thu thiếu. Tồn và sổ tiền vẫn ghi cùng giao dịch bán. Định lượng theo quy tắc vòng 5, **trừ lúc thu tiền**, chưa trừ khi bar pha chế.

## Bằng chứng
- Chrome desktop: cấu hình tại giao diện rồi gọi hai ly L giá gốc 40.000 ₫, chọn ít đường/không đá và topping trân châu 7.000 ₫ + thạch 5.000 ₫; thêm một ly M 30.000 ₫ không topping. Bar hiện đúng nội dung. Thu một ly L với topping 52.000 ₫ và phần còn lại 82.000 ₫; bàn đóng.
- Cùng lần chạy, tồn sữa / trân châu / thạch (L/kg/kg): **1/0,200/0,200 → 0,800/0,165/0,175 → 0,475/0,130/0,150**. So lại phần món không có tùy chọn trong Chrome, gồm cả hai hóa đơn và tồn nguyên liệu.
- PostgreSQL 18.6 kiểm bỏ nhóm bắt buộc, vượt topping, chọn trùng, gửi lại, lưu cấu hình mới, giữ lựa chọn cũ và chặn cấu hình lồng nhau. Đối chiếu giá từng SKU trên chứng từ; kiểm két 234.000 ₫ sau khi bắt đầu từ 100.000 ₫. Hai ly cùng SKU nhưng khác chọn và ghi chú vẫn tạo hai dòng bar. Các ca dùng app và DB cách ly với dữ liệu thử.

## Còn thiếu / chưa xác minh
- Chưa có thay nguyên liệu tự động trong công thức (ví dụ thay sữa bò bằng yến mạch và đồng thời bỏ sữa bò), cảnh báo dị ứng, combo có quy tắc giá riêng, dùng chung nhóm giữa nhiều món, hay đồng bộ tạm hết sang kênh khác. SKU đã ngừng bán bị chặn; chưa tự ẩn topping theo tồn thực tế trước pha chế.
- Chưa áp dụng cụm cho POS bán nhanh/mang đi và chưa kiểm máy in bar, trả/hủy kèm hoàn nguyên liệu, Android hoặc production. Không commit, push hoặc deploy.
- Giữ đầy đủ 294 ID trong danh mục; trạng thái kiểm được chỉ thuộc phạm vi kịch bản ghi rõ, không phải tuyên bố đã đủ mọi nghiệp vụ.

## Áp mã và chạy lại
Patch **tích lũy vòng 1–7**, áp trên checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`, không áp chồng patch cũ.

```sh
git apply --check Slink-workflows-v7-tu-main.patch
git apply Slink-workflows-v7-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/dining-menu.test.js
node e2e/dining-menu-browser.js  # cần Playwright/Chromium
```
