# Slink: bán sỉ / đại lý, vòng 2

## Đã làm và kiểm được

- Bật mô hình **Đại lý / bán sỉ** ở **Cài đặt → Nghiệp vụ chuyên ngành** để hiện mục **Bán sỉ / đại lý**. Danh mục, khách, kho, đơn bán, sổ và trả hàng dùng dữ liệu thật của cửa hàng, không lưu vào mô hình giả riêng.
- Lập báo giá nhiều dòng theo khách sỉ/đại lý và kho xuất, giữ đơn giá, có ngày hết hạn theo múi giờ cửa hàng, tải báo giá dạng văn bản và tạo bản sửa đổi. Bản sửa giữ liên kết về bản trước; bản trước vẫn tra được nhưng không chuyển đơn được. Chưa gửi báo giá tự động.
- Chuyển báo giá thành đúng một đơn sỉ và giữ tồn một lần. Báo giá phát hành chưa giữ tồn, chưa thu hoặc ghi doanh thu. Không có đủ hàng thì không giữ một phần âm thầm.
- Xác nhận giao nhiều đợt bằng mã phiếu riêng. Mỗi đợt mới sinh một đơn bán và khoản phải thu theo số thực giao. Dùng giao dịch chung với POS để trừ hàng, ghi công nợ và lưu liên kết chứng từ cùng lúc. Giữ giá đã báo, không lấy lại giá bán lẻ.
- Thu nợ theo từng chứng từ qua luồng tài chính hiện có. Thanh toán dùng phương thức đã nhận; không kết nối ngân hàng thật. Hủy phần chưa giao chỉ giải phóng tồn còn giữ, không sửa hàng đã giao hoặc khoản nợ đã phát sinh. Việc trả hàng của đơn đã ghi vẫn theo luồng trả hàng hiện hữu, không tự mở lại số lượng còn giao của đơn sỉ.

### Ca đối chứng

| Mốc | Có trong kho | Đang giữ | Phải thu |
|---|---:|---:|---:|
| Lập báo giá, 5 chai × 12.000 ₫ | 8 | 0 | 0 ₫ |
| Chuyển thành đơn sỉ | 8 | 5 | 0 ₫ |
| Giao 3 chai, PG-01 | 5 | 2 | 36.000 ₫ |
| Giao 2 chai, PG-02 | 3 | 0 | 60.000 ₫ |
| Ghi đã nhận 20.000 ₫ cho PG-01 | 3 | 0 | 40.000 ₫ |

PG-01 còn 16.000 ₫, PG-02 còn 24.000 ₫; tổng 40.000 ₫. Trong kiểm thử PostgreSQL, hai yêu cầu cùng mã phiếu giao tạo đúng một chứng từ; thử lại với khóa ban đầu nhận đúng kết quả cũ. Đồng thời kiểm chặn giao vượt số lượng, bảo vệ hàng đã giữ khỏi đơn POS khác, bỏ phần chưa giao, và phân quyền giữa hai cửa hàng.

### Tái lập

- API: `node --test server/test/wholesale.test.js`
- PostgreSQL native: migrate cơ sở dữ liệu thử trên máy cục bộ với role `slink_migrator`, đặt `SLINK_WORKFLOW_NATIVE_URL` dùng `slink_app` và DB tên `slink_test_*`, chạy các bài kiểm thử workflow. Không chạy nhầm trên dữ liệu thật.
- Giao diện: với Playwright cục bộ, chạy `node e2e/wholesale-browser.js`; tùy chọn `SLINK_PLAYWRIGHT_MODULE`, `PLAYWRIGHT_EXECUTABLE_PATH` và `SLINK_E2E_SCREENSHOT_DIR`.
- Xem `BUSINESS_WORKFLOWS_SCOPE.csv` để tra giữ nguyên 294 mã, trạng thái cũ, bổ sung vòng 1 và bổ sung vòng 2. “Chưa kiểm thêm” không có nghĩa tính năng không tồn tại. “Một phần” không được coi là đã đáp ứng cả mã nghiệp vụ.

## Còn lại hoặc chưa xác minh

- **Đại lý:** bảng giá tự động theo nhóm/bậc, quy cách/MOQ, giao từ nhiều kho hoặc giao thẳng nhà cung cấp, cọc trước giao, hạn nợ theo từng chứng từ, hợp đồng khung, cổng đại lý, hoa hồng, đơn giao lỗi/luồng trả riêng và hóa đơn điện tử. Chưa làm luồng duyệt hai người, app bên ngoài, hay vận đơn điện tử; người có quyền bấm chuyển báo giá là người duyệt ở bản này.
- **Cà phê/nhà hàng:** gộp/tách hóa đơn theo món, công thức/hao hụt, topping chuyên ngành, hàng đợi đẩy tức thời và phân quyền bếp riêng.
- **Khách sạn:** sổ phòng, cọc/tất toán, chốt đêm, giờ/ngày, quỹ phòng chưa gán và OTA.
- **Các mô hình còn lại:** chưa nghiệm thu toàn bộ danh mục chức năng/ngoại lệ, thiết bị thật hay môi trường của khách. Không suy ra đủ 294 mã từ vài ca chạy.
- **Phát hành:** không chạm `main` hoặc production. Mã ở bản làm việc của nhánh riêng và bản patch kèm theo, chưa đẩy mã lên GitHub.

## Bằng chứng chính

- `08-wholesale-quote.png`, `09-wholesale-reserved.png`, `10-wholesale-first-dispatch.png`, `11-wholesale-reconciled.png`, `12-wholesale-quote-revisions.png`.
- `wholesale-browser.log`, `wholesale-integration.log`, `wholesale-native-pg.log`. Toàn bộ giao dịch thử dùng dữ liệu giả trong cửa hàng/cơ sở dữ liệu cô lập; thao tác và lưu trữ qua ứng dụng thật.
