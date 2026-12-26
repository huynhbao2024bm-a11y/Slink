# Slink vòng 9 · Giá bán sỉ theo nhóm, bậc số lượng và quy cách đặt

## Đã làm và kiểm được
- **Bán sỉ / đại lý → Giá bậc và quy cách theo nhóm khách**: chủ cửa hàng tìm SKU và cấu hình riêng cho hai nhóm **Đại lý** và **Khách sỉ**. Mỗi nhóm có tối thiểu, bội số đặt và tối đa 12 bậc. Bậc đầu bắt đầu đúng mức tối thiểu, các ngưỡng không trùng và phải theo bội số; giá bậc sau không được cao hơn bậc trước. Không có quy tắc của nhóm thì giữ luồng báo giá thỏa thuận hiện hành.
- **Tính giá bán sỉ** áp bậc cao nhất đã đạt cho toàn bộ số lượng dòng SKU (không chia dải bậc). Khi lưu, máy chủ tính lại theo nhóm khách và số lượng; giá sai, đặt thiếu, sai bội số và phiên bản giá xem trước đã lỗi thời đều bị chặn. Chủ cửa hàng mới được chỉnh biểu giá; quản lý có thể tính giá và vẫn chịu quyền chiết khấu/giá vốn hiện hành.
- Báo giá lưu giá chốt và bậc tại thời điểm lập. Sau khi đổi giá hoặc quy cách, báo giá cũ đang còn hiệu lực vẫn chuyển đơn và xuất theo giá cũ. Mức tối thiểu và bội số chỉ áp **lúc đặt**, không buộc từng đợt giao phải đủ bội; không giao vượt số còn lại. Báo giá sửa đổi tính theo quy tắc tại thời điểm lập bản mới; mã báo giá cũ vẫn được giữ theo nghiệp vụ vòng 2.
- Chrome: cấu hình Đại lý bậc **10/50/100** với **13.000/11.000/10.000 ₫**, tối thiểu 10 và bội 10. Chặn 9 và 55. Sau khi chốt 100 đơn vị, sửa bảng giá bậc 100 lên **10.500 ₫** nhưng giao **17 + 83** vẫn tạo hai khoản phải thu **170.000 ₫ + 830.000 ₫**, không tái tính theo lượng giao. Kho **120 tồn/0 giữ → 120/100 → 103/83 → 20/0**. File báo giá tải từ app ghi 1.000.000 ₫.
- PostgreSQL 18.6: kiểm thêm khác giá giữa hai nhóm cho cùng SKU, bán lẻ vẫn 15.000 ₫, quản lý không chỉnh quy tắc, gửi lại báo giá không đổi giá dù chính sách đã cập nhật, và gỡ giá theo nhóm không làm mất giá nhóm còn lại.

## Còn thiếu / chưa xác minh
- Chưa có bảng giá theo từng khách, chi nhánh, thời gian hiệu lực định trước hoặc giá lũy tiến tính riêng từng khúc số lượng. Bội số được tính theo số đơn vị tồn, chưa có chọn SKU quy cách thùng/kiện hoặc tự quy đổi nhiều đơn vị. Chưa có luồng xin duyệt ngoại lệ giá, cổng đặt hàng cho đại lý hay hợp đồng khung.
- Chạy app trên DB cách ly với dữ liệu thử; chưa kiểm Android hoặc cửa hàng đang hoạt động, chưa commit/push/deploy. Danh mục còn các nghiệp vụ chưa làm hoặc chưa xác minh; giữ đủ 294 ID cũ.

## Áp mã và chạy lại
Patch **tích lũy vòng 1–9**, áp trên checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`, không áp chồng patch cũ.

```sh
git apply --check Slink-workflows-v9-tu-main.patch
git apply Slink-workflows-v9-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/wholesale-pricing.test.js
node e2e/wholesale-pricing-browser.js  # cần Playwright/Chromium
```
