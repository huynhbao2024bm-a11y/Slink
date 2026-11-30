# Quản trị Slink

Trang quản trị dùng cho vận hành nền tảng. Đăng nhập Slink, mở **Cài đặt → Quản trị Slink** hoặc vào đường dẫn nội bộ đã bàn giao. Sau đó chọn gửi mã qua email và nhập mã 6 chữ số. Mã hiệu lực 5 phút, tối đa 5 lần thử. Phiên quản trị hết hạn sau 30 phút. Trình duyệt cần kết nối máy chủ để dùng trang này.

## Quyền và nghiệp vụ

| Phân hệ | Đã có | Phần cần hoàn tất |
| --- | --- | --- |
| Hệ thống và pháp lý | Thông tin pháp danh, ảnh PNG biểu trưng kèm URL xác thực, bốn trang chính sách có phiên bản, banner hẹn giờ, bảo trì chặn yêu cầu ghi qua API cửa hàng. Mỗi lần đọc cấu hình lấy từ database. | Trình soạn thảo hiện lưu văn bản an toàn. Chưa có soạn thảo Markdown/HTML. Cần điền nội dung đã duyệt và URL chứng nhận thật trước công bố. |
| Gói và hạn mức | Giá thường/giá ưu đãi gói 1/6/12 tháng, ngày thử, hạn mức AI theo trạng thái và công tắc từng luồng AI. Hạn mức bắt đầu áp dụng khi Super Admin bật tùy chọn áp dụng. | Các công tắc hạ cấp cho đồng bộ và xuất sổ thuế cần thiết kế riêng để người dùng còn truy cập dữ liệu và gửi lại giao dịch đang chờ. |
| Cửa hàng và tài khoản | Tìm theo tên, điện thoại, email chủ hoặc mã; lọc gói/trạng thái; số đơn, lượt AI, lần bán gần nhất; khóa/mở, thu hồi phiên, gia hạn Pro, tặng lượt AI và ngày thử. | Chưa có kho demo được đánh dấu, có bản gốc và quy trình reset. Xóa dữ liệu cần xác minh chủ yêu cầu, phạm vi lưu giữ chứng từ và quy trình thực thi có nghiệm thu. |
| AI | Sửa hướng dẫn bổ sung, model chính/dự phòng, giới hạn token, temperature, bật/tắt cho ba tác vụ. Theo dõi lượt và token do nhà cung cấp trả về. Chi phí ước tính dựa trên đơn giá cấu hình hiện tại. | Chưa thu thập dữ liệu huấn luyện từ cửa hàng. Cần quy trình chọn tham gia, ẩn danh và kiểm tra trước khi xuất JSONL. |
| Thanh toán và giới thiệu | Ghi tiền gói thủ công, gia hạn trong cùng giao dịch, chống ghi trùng theo mã ngân hàng, xuất CSV, liên kết giới thiệu bằng mã cửa hàng, đề xuất/duyệt, kiểm tra tiền gói, bảy ngày có đơn và đơn hàng và trùng thông tin. Ưu đãi được áp dụng vào khoản thanh toán thủ công tiếp theo theo số tháng còn lại. | Chưa nối webhook tiền gói payOS. Webhook tiền bán của cửa hàng là luồng riêng. Chưa tự ghi nguồn giới thiệu lúc đăng ký, thu thập mã thiết bị, hoàn tiền gói hoặc theo dõi trạng thái giao dịch ngân hàng chưa xác nhận. |
| Bảng điều khiển | Đăng ký 24 giờ/7 ngày/30 ngày, DAU/WAU dựa trên đơn hợp lệ, D7/D30 tính trên nhóm đủ thời gian quan sát, chuyển đổi thử sang trả phí, tiền gói thu lũy kế, tiền gói quy đổi tháng và tổng đơn. | Các số liệu hiện hiển thị dạng bảng. MRR quy đổi theo giao dịch cuối đang còn hiệu lực, chưa phải dự báo doanh thu định kỳ đã ký. |
| Phân quyền và nhật ký | Super Admin và Ops, kiểm tra quyền tại server và DB, OTP gắn phiên, xác nhận bằng mã chữ, nhật ký chỉ ghi thêm có dữ liệu trước/sau và bộ lọc. Super Admin cấp hoặc thu hồi Ops từ tài khoản đã xác minh. | Quản trị viên cấp cao đầu tiên khởi tạo qua quy trình phát hành. Mở rộng quyền cấp Super Admin khác cần gắn danh sách email được duyệt. |

Ops có thể xem cửa hàng, số liệu, giao dịch gói, thông tin cấu hình được cấp quyền và nhật ký đã lược các thay đổi nhạy cảm. Ops được đề xuất duyệt giới thiệu và tặng tối đa 7 ngày thử mỗi cửa hàng trong 30 ngày. Các hành động khóa, cấp quyền, duyệt thưởng cuối cùng và ghi tiền gói thuộc Super Admin. Khóa ở máy chủ có hiệu lực với yêu cầu mới. Bản đã tải xuống máy ngoại tuyến không thể thu hồi từ xa.

Ứng dụng chặn truy cập trực tiếp vào các bảng quản trị đối với vai trò chạy web. Từng lệnh quản trị kiểm tra vai trò và OTP còn hiệu lực. Thao tác ghi có lý do và mã chống gửi trùng. Nhật ký được giữ khi thay đổi thành công trong cùng giao dịch. Quyền truy cập dữ liệu cửa hàng vẫn dùng vai trò thành viên như trước.

## Kích hoạt khi phát hành

1. Dùng quy trình sao lưu, chạy migration, kiểm tra quyền rồi triển khai mã.
2. Cấu hình riêng trên Render: `SLINK_SUPER_ADMIN_EMAILS` bằng email quản trị đã chốt, `SLINK_ADMIN_OTP_SECRET` bằng bí mật ngẫu nhiên dài ít nhất 32 ký tự, và thông tin dịch vụ gửi email OTP hiện hành. Giữ các khóa Gemini và nhà cung cấp trong bí mật máy chủ.
3. Tại môi trường vận hành có kết nối migration và TLS được bảo vệ, chạy `node scripts/platform-admin-bootstrap.js <email-quản-trị>`. Công cụ cấp quyền lần đầu. Với email mới, tài khoản ở trạng thái chờ xác minh và không có mật khẩu mặc định được phân phối.
4. Đăng nhập Google bằng đúng email đã xác minh, mở trang nội bộ và kiểm tra việc nhận OTP.

## Nghiệm thu

Bộ máy chủ đạt 134/134. Bài tích hợp quản trị kiểm tra từ chối tài khoản thường và email chưa xác minh, OTP sai/đúng/dùng lại, quyền Ops, xác nhận thao tác, tặng ngày, kiểm soát gửi lại, khóa/mở, lịch sử, thu gói, CSV, bảo trì, xuất bản chính sách an toàn và ngắt AI. Trình duyệt được thử ở 390×844 và 1440×900. PostgreSQL 18 local chạy nghiệp vụ bán/hoàn, kho, công nợ, quyền quản trị và diễn tập sao lưu/khôi phục 69 bảng từ dữ liệu thử. Các bước chuyển lên Render và gửi OTP thật vẫn chờ cấu hình production.
