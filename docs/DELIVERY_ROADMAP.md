# Slink · Tiến độ và điều kiện bàn giao

**Cập nhật ngày 26/12/2026.** Bản phát hành gần nhất có bằng chứng là [#125](history/2026-12.md) tại `4f33b22`. Mã sửa kho, GHN và SIK ở `dc6e28b` đang trên nhánh phát triển. Chưa triển khai bản này lên dịch vụ đang chạy.

## Ưu tiên tiếp theo

| Việc | Phạm vi và điều kiện | Bằng chứng cần có |
| --- | --- | --- |
| 1. Giữ đúng tiền và hàng | Đối chiếu phiếu nhập, thanh toán một phần, công nợ, hoàn hàng, kiểm quỹ và gửi lại. | [Bài kiểm tra ngày 19/12](acceptance/MERCHANT_ACCEPTANCE_20261219.md) đạt 27/27 trên PGlite và PostgreSQL 18.6 tạm. Cần lặp lại trên bản triển khai thử, kiểm tra số liệu cũ và nhiều thiết bị. |
| 2. Kiểm tra thao tác từng ngành | Hoàn thành 10 luồng trình duyệt từng dừng ở bước tìm biểu mẫu cho quán ăn, lưu trú, bán sỉ. | Đi từ giao diện đến chứng từ và kiểm tra kết quả lưu, kể cả khi tải lại. |
| 3. Xác nhận tích hợp | Cần cửa hàng thử tách biệt, GHN thử nghiệm và Gemini với ảnh đã che thông tin riêng. | Xác nhận gửi đơn, cập nhật phí, hoàn hàng, đối soát thu hộ và chất lượng nhận dạng ảnh. Phản hồi mô phỏng chỉ chứng minh cách Slink xử lý. |
| 4. Kiểm soát phát hành | Xác minh bản sao lưu, cập nhật đến [20261219140000](../server/migrations/20261219140000_merchant_reconciliation.sql), kiểm tra quyền và cấu trúc trước khi triển khai. | [Quy trình phát hành](DEPLOYMENT.md), kiểm tra sau triển khai, diễn tập khôi phục và quay lui, kiểm tra nâng cấp ứng dụng. |

## Các điều kiện còn mở

Đối chiếu [bảy điều kiện bàn giao](BUILD_CHARTER.md) trước mỗi lần mở rộng phạm vi sử dụng.

- **Nghiệp vụ và dữ liệu** — thử với cửa hàng riêng, đối chiếu sổ sau khi ngắt mạng, gửi lại, đăng nhập ở máy khác và khôi phục bản sao.
- **Quyền và riêng tư** — kiểm tra phân quyền trên bản triển khai, hồ sơ pháp lý và khả năng xử lý yêu cầu dữ liệu.
- **Nền tảng** — phân biệt kết quả trình duyệt giả lập kích thước với cài đặt và nâng cấp thật trên iOS, Android.
- **Tích hợp và vận hành** — kiểm tra từng dịch vụ được cung cấp, giới hạn, sự cố, theo dõi, hỗ trợ và khôi phục. Xem [điều kiện tích hợp](COMMERCIAL_READINESS.md).
- **Nghiệm thu cửa hàng** — chủ và nhân viên tự thiết lập, bán, nhập kho và chốt ngày trên dữ liệu đại diện.

## Nhật ký gần nhất

### 26/12 · Dọn mã nguồn và tài liệu

Gom các tệp chức năng vào [client](../client/), dùng [danh sách tài nguyên chung](../server/public-assets.js) cho web, Android và bản xem trước. Đối chiếu trước và sau khi di chuyển cho thấy 73 đường dẫn giữ nguyên nội dung, hai gói JS và CSS khớp, mã tài nguyên Android vẫn là `24e9358dab1d607d8783`. Kiểm tra trước phát hành tại máy đạt. Chưa ký hoặc phát hành APK.

### 19/12 · Sửa tám lỗi trên nhánh phát triển

GHN giữ môi trường, kiểm tra thông tin lấy hàng, nơi nhận, tiền còn phải thu và thứ tự cập nhật phí. SIK giới hạn duyệt theo lựa chọn và bảo vệ thay đổi giá mới hơn. Phiếu nhập dùng giá vốn bình quân và phân biệt nhập mua với tăng số lượng. [Kết quả và giới hạn](acceptance/MERCHANT_ACCEPTANCE_20261219.md).

## Hồ sơ cũ

- [Tháng 12 đến ngày 19](history/2026-12.md) gồm triển khai #125, cơ sở dữ liệu, GHN và SIK.
- [Tháng 11](history/2026-11.md) gồm quản trị, phát hành Android, kho và đối soát.
- [Mốc ban đầu và nhật ký quyết định](history/baseline.md) giữ nguyên các mốc và ưu tiên ở thời điểm lập kế hoạch.
