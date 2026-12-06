# Slink vòng 6 · Ghi hao hụt nguyên liệu, không tạo doanh thu

## Đã làm và kiểm được
- **Phục vụ bàn → Ghi hao hụt nguyên liệu**: chủ/quản lý có quyền sửa hàng chọn kho, lý do (đổ/vỡ, pha hoặc chế biến sai, hết hạn, dùng nội bộ, lý do khác), ghi chú và tới 20 nguyên liệu. Mỗi lượng dùng đúng đơn vị kho, tối đa ba chữ số thập phân. Ghi lý do khác bắt buộc có ghi chú.
- Cả phiếu cập nhật tồn và phát sinh kho trong một giao dịch. Không tạo hóa đơn, thanh toán, phiếu quỹ hay công nợ. Từ chối khi hàng đã đổi đơn vị, thiếu tồn khả dụng hoặc không thuộc kho/cửa hàng đang thao tác. Phiếu có mã chung để tra thẻ kho; màn lịch sử cho xem 25 phiếu mới nhất của kho đang hoạt động được chọn.
- Chrome: có sẵn một giao dịch bán 12.000 ₫ với két 112.000 ₫. Ghi một phiếu pha sai gồm 0,250 L sữa và 2 ly: sữa từ 5 L còn 4,750 L, ly từ 4 còn 2. Két vẫn 112.000 ₫, doanh thu thuần vẫn 12.000 ₫ và số đơn vẫn 1. Tải lại trang thấy đúng phiếu.
- PostgreSQL 18.6: đối chiếu phiếu, lịch sử và thẻ kho; phiếu hai dòng bị chặn toàn bộ nếu dòng sau thiếu tồn. Hai yêu cầu cùng mã trả cùng phiếu; dùng lại mã khác nội dung bị từ chối. Hai phiếu khác mã cạnh tranh lượng thiếu chỉ ghi được một. Đổi kho không đổi tồn ở kho cũ. Thu ngân không đọc hoặc ghi phiếu qua API. Kiểm thêm lý do đổ/vỡ, hết hạn và dùng nội bộ. Tiền két và các chỉ số hóa đơn/doanh thu không đổi.

## Chưa làm và chưa xác minh
- Chưa xử lý lô/serial hoặc loại trừ tồn theo ngày hết hạn lô. Chưa có phiếu đảo/sửa, luồng duyệt, liên kết hủy/làm lại món đang ở bàn, hoặc in/xuất danh sách dài. Dùng nội bộ là lý do trừ lượng nhập thủ công, chưa tự bung công thức món. Chưa đưa giá trị hao hụt vào báo cáo lãi/lỗ; kiểm không phát sinh doanh thu không có nghĩa giá vốn/chi phí hao hụt đã theo dõi.
- Chưa có đối chiếu cuối ngày giữa tiêu hao lý thuyết, hao hụt và số đếm thực tế. Chưa kiểm trên Android, thiết bị quầy, kho đã khóa hay dữ liệu production. Không commit, push hoặc deploy.

## Bằng chứng và áp mã
Gói có patch tích lũy vòng 1–6; áp vào checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`, không áp chồng patch cũ. Hai ảnh Chrome và log kiểm thử nằm trong `bang-chung/`. Danh mục giữ nguyên cả 294 ID và cột các vòng trước.

```sh
git apply --check Slink-workflows-v6-tu-main.patch
git apply Slink-workflows-v6-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/dining-waste.test.js
node e2e/dining-waste-browser.js  # cần Playwright/Chromium
```

Để chạy lại trên PostgreSQL, trỏ `SLINK_WORKFLOW_NATIVE_URL` tới role `slink_app` và database localhost `slink_test_*` đã chạy migration; không dùng database đang vận hành.
