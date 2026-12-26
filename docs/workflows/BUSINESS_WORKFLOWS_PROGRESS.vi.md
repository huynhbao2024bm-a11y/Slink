# Slink: triển khai nghiệp vụ, vòng 1

Phạm vi đích: 294 mã gốc, 101 cụm gốc, 32 cụm thiết kế trong 7 mô-đun. Xem bảng CSV cùng thư mục để theo dõi từng mã. Trạng thái cũ không được thay bằng kết luận mới nếu chưa có bằng chứng.

## Cách chạy

1. Cài phụ thuộc và khởi động Slink theo quy trình phát triển của kho.
2. Vào **Cài đặt → Nghiệp vụ chuyên ngành**. Chọn **Nhà hàng** hoặc **Khách sạn**, lưu rồi mở mục **Phục vụ bàn** hoặc **Lưu trú**. Cơ sở kết hợp có thể bật hai mục. Đây là tùy chọn menu của cửa hàng; không thay quyền phía máy chủ và không xóa lịch sử khi ẩn.
3. Nhà hàng: tạo bàn, mở phiên, tìm món từ danh mục thật của cửa hàng, thêm món theo trạm, gửi mới đến trạm, cập nhật trạng thái và chốt qua POS. Cần có tồn thích hợp cho hàng theo dõi tồn và mở ca nếu thu tiền mặt. Đơn và tiền đi vào luồng bán hàng hiện hữu, không nhập lại riêng vào sổ.
4. Khách sạn: tạo phòng, đặt theo phòng cụ thể và đêm, sửa/hủy đặt khi chưa nhận khách, nhận phòng đã dọn; ghi khách rời rồi dọn buồng. Ghi khách rời chỉ đóng việc sử dụng phòng, chưa quyết toán tiền lưu trú.

## Phạm vi đã làm, không phải bản phát hành production

- **Lưu trú:** quỹ phòng theo từng phòng/đêm, giá đêm cố định, đặt trực tiếp, sửa ngày/phòng, hủy, chặn hai đặt trùng đêm, ngày trả loại khỏi kỳ bán, chặn quá sức chứa, trạng thái buồng, ghi khách rời và trả buồng về cần dọn. Không mô tả như PMS đủ nghiệp vụ.
- **Nhà hàng / cà phê:** khu/bàn, phiên và sức chứa, chuyển bàn, vé món theo bếp/bar, chuyển trạng thái từng món, ghi lý do khi hủy, gửi bổ sung không gửi lại dòng cũ, chốt đơn POS, thu đủ bằng tiền mặt/chuyển khoản đã nhận, mở lại bàn sau chốt.
- **Cài đặt mô hình:** lưu riêng mỗi cửa hàng và chỉ hiện menu chuyên ngành theo cài đặt.
- **Vẫn mở:** phòng theo giờ/ngày, giữ không gán phòng theo loại, folio/chốt đêm/tất toán và OTA thực; gộp/tách hóa đơn bàn, topping/công thức/hao hụt và tăng cường đồng bộ KDS; vòng đời bán sỉ riêng, cùng các mã chưa nghiệm thu hoặc cần dịch vụ ngoài. Nhà hàng chưa có vai trò bếp chuyên biệt, máy in bếp, đồng bộ tức thì hoặc thanh toán ngoại tuyến theo bàn. Bản thử không kết nối thẻ/ngân hàng thật, không nhận tiền thật và không triển khai production.

## Kiểm thử

- Kiểm thử giao dịch: `node --test server/test/lodging.test.js server/test/dining.test.js server/test/workflow-profile.test.js`.
- Có thể chạy lại ba test với PostgreSQL native đã migrate bằng URL `SLINK_WORKFLOW_NATIVE_URL` chỉ cho DB thử cục bộ tên `slink_test_*` và role `slink_app`.
- Trình duyệt: cài Playwright ở môi trường QA, chạy `node e2e/lodging-browser.js` và `node e2e/dining-browser.js`. Có thể đặt `SLINK_E2E_SCREENSHOT_DIR`; không dùng dữ liệu khách thật.
- Không đánh dấu đủ toàn bộ 294 trường hợp từ các lần thử đại diện. Tích hợp ngoài, thiết bị thật, đa điểm bán và nghiệm thu tại cơ sở chưa thuộc kết quả vòng này.
