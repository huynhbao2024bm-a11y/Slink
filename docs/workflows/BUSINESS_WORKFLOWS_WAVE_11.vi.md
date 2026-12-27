# Slink vòng 11 · Chuyển phòng đang ở, lịch sử và bàn giao buồng

## Đã làm và kiểm được
- **Lưu trú → Khách và đặt chỗ → Thao tác → Chuyển phòng đang ở**. Chủ/quản lý chọn phòng khác và nhập lý do. Chỉ chuyển kỳ đang ở có ngày nhận đã xác nhận và còn đêm đặt. Phòng đích phải sạch, đủ chỗ, không còn khách và không trùng bất kỳ đêm còn lại. Nếu kỳ đã quá ngày trả, cần xác nhận gia hạn trước.
- Chuyển các đêm từ hôm nay đến trước ngày trả. Không sửa phòng ghi trên các đêm đã qua; lịch phòng đọc giữ chỗ thật thay vì lấy phòng hiện tại áp ngược cả kỳ. Mỗi kỳ ở chỉ có một phòng mỗi đêm. Khi đối chiếu chốt ngày trước đó, dùng phòng đã giữ cho đúng ngày.
- Giữ một mã kỳ ở và sổ phòng: tiền cọc, dịch vụ, bút ghi đã có, và đơn giá đã chốt không đổi khi chuyển. Không tự sinh phụ thu hay thu/hoàn tiền. Phòng cũ thành **Cần dọn**, không được nhận khách mới trước khi đánh dấu đã dọn. Khi trả phòng, đánh dấu buồng khách đang ở; lịch sử phòng cũ → phòng mới, lý do và số đêm chuyển vẫn xem trong sổ sau tất toán.
- **Chrome**: chặn chuyển A101 sang C301 vì vướng một đêm khách khác đã đặt. Chuyển hợp lệ A101 → B201 cho 3 đêm còn lại, giữ giá **250.000 ₫/đêm** dù B201 niêm yết 400.000 ₫. Cọc 100.000 ₫ và minibar 50.000 ₫ còn nguyên; két không tăng lúc chuyển. Khách trả phòng cùng ngày, tất toán **200.000 ₫ tiền mặt** do tính một đêm theo quy tắc có sẵn, két **100.000 → 300.000 ₫**, số dư sổ 0.
- **PostgreSQL 18.6**: quá khứ vẫn ghi A101, hôm nay và các đêm sau ghi B201; kiểm chốt ngày cũ vẫn nhận A101, chặn phòng bẩn/đang có khách/không đủ chỗ và một lịch đặt tương lai, hai yêu cầu giống nhau cho cùng dấu chuyển, sau khi dọn phòng cũ có thể nhận khách mới; trả phòng chỉ đổi tình trạng của phòng mới. Không dùng dữ liệu thật.

## Còn thiếu / chưa xác minh
- Chưa chuyển phòng hàng loạt, không chuyển khách giữa cơ sở, không đổi phòng với nhau trong cùng giao dịch, không lập lịch chuyển ngày tương lai; không cộng/trừ chênh lệch tiền phòng tự động. Chưa phân công dọn theo nhân viên/tầng hay có bước kiểm buồng riêng.
- Chưa kiểm Android, nhập liệu từ khách sạn thực hoặc production. Chưa commit/push/deploy. Danh mục giữ đủ 294 ID; đây không phải tuyên bố đã đủ cả dự án.

## Áp mã và chạy lại
Patch **tích lũy vòng 1–11**, áp trên checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`, không áp chồng patch cũ.

```sh
git apply --check Slink-workflows-v11-tu-main.patch
git apply Slink-workflows-v11-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/lodging-room-move.test.js
node e2e/lodging-room-move-browser.js  # cần Playwright/Chromium
```
