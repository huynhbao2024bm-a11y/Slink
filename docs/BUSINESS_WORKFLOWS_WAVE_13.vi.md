# Slink vòng 13 · Biểu giá theo ngày và giữ giá từng đêm

## Đã làm và kiểm được
- **Lưu trú → Biểu giá phòng theo ngày**: chủ cơ sở dùng giá riêng theo phòng và ngày. Chọn khoảng 1–90 đêm, áp cho mọi ngày, ngày thường hoặc thứ Bảy/chủ nhật. Có thể chỉnh một đêm lễ và gỡ giá riêng để quay về giá mặc định cho đặt mới. Cấu hình không sửa giá của kỳ đã lập.
- **Xem giá từng đêm** trước khi đặt/sửa/gia hạn. Mỗi đêm cho biết giá mặc định, giá riêng hoặc giá đã giữ. Máy chủ tính lại và yêu cầu xác nhận khi có giá riêng; xác nhận cũ bị chặn nếu giá đã đổi. Một kỳ ở giữ giá từng đêm. Sửa đặt cùng phòng giữ giá các đêm trùng, chỉ tính mới đêm thêm; đổi phòng trước check-in báo theo phòng mới. Chuyển phòng đang ở không thay giá đã giữ; gia hạn báo giá cho các đêm thêm theo phòng hiện tại và yêu cầu xác nhận khi khác giá gốc.
- Tính tiền sổ phòng, đối soát và chốt đêm theo giá đã giữ cho đúng ngày. Kỳ cũ chưa có giá từng đêm và đêm thực ở ngoài thời gian đã chốt sử dụng giá cố định gốc, không lấy lại bảng giá mới. Không đổi quy tắc một đêm nếu nhận và trả cùng ngày; không tạo thu tiền lúc chỉ xem hoặc cấu hình giá.
- **Chrome**: xem và lưu hai đêm **350.000 + 480.000 = 830.000 ₫**. Đổi bảng giá đêm đầu lên 500.000 ₫; kỳ đã lưu vẫn giữ hai giá. Nhận và trả trong ngày chỉ tính đêm đầu **350.000 ₫**, sổ về 0 và két thử **100.000 → 450.000 ₫**. Đối soát ngày ghi đúng 350.000 ₫.
- **PostgreSQL 18.6**: chặn xác nhận giá cũ, kiểm sửa và gia hạn giữ giá cũ/giá mới đúng ngày, bộ lọc cuối tuần, gỡ giá riêng và giữ giá khi chuyển phòng. Ca lịch sử dùng ngày lưu trú lùi trong cơ sở dữ liệu thử, giữ giá do app đã chốt: **360.000 + 480.000 = 840.000 ₫**. Chốt đêm đầu, tất toán, rồi chốt đêm thứ hai không ghi trùng; ngân hàng ghi tiền thực nhận vào đúng ngày tất toán. Kiểm hồi quy chốt đêm và chuyển phòng cũ.

## Còn thiếu / chưa xác minh
- Chưa có giá theo giờ, phụ thu giờ trả, gói ăn sáng, giá theo số khách, mã giảm hoặc thuế tự động. Chưa có lịch mùa lặp lại vô hạn, tự nhận diện ngày lễ, điều chỉnh thủ công sau tất toán hoặc đồng bộ giá OTA. Mỗi lần cấu hình chọn ngày cụ thể tối đa 90 đêm và chỉ áp cho giá bán mới.
- Chưa kiểm Android hay dữ liệu cơ sở thực. Chưa commit/push/deploy. Danh mục giữ đủ 294 ID.

## Áp mã và chạy lại
Patch **tích lũy vòng 1–13**, áp trên checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`, không áp chồng patch cũ.

```sh
git apply --check Slink-workflows-v13-tu-main.patch
git apply Slink-workflows-v13-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/lodging-rates.test.js
node e2e/lodging-rates-browser.js  # cần Playwright/Chromium
```
