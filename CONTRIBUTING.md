# Đóng góp vào Slink

Đọc [chỉ dẫn dự án](AGENTS.md) và [bản đồ tài liệu](docs/README.md) trước khi sửa. Trao đổi phạm vi trên issue, rồi tạo nhánh từ `origin/main`. Dùng một PR cho một thay đổi có thể kiểm tra và triển khai riêng.

1. Dùng Node theo `.nvmrc`, chạy `pnpm install --frozen-lockfile`, rồi `pnpm dev`. Chỉ dùng dữ liệu thử.
2. Chạy `pnpm test`. Sửa giao diện thì thử trình duyệt ở kích thước liên quan. Sửa quyền, kho, tiền hoặc migration thì thử trên PostgreSQL với vai trò ứng dụng, gồm lỗi giữa chừng, gửi lại và truy cập chéo cửa hàng.
3. Trong PR, nêu lý do, tệp và dữ liệu bị ảnh hưởng, cách tái hiện, bằng chứng kiểm thử, thứ tự triển khai và cách quay lại nếu cần. Gắn issue và người phụ trách duyệt.
4. Đợi hai kiểm tra bắt buộc và người duyệt xác nhận. Khi được giao phát hành, làm theo [quy trình triển khai](docs/DEPLOYMENT.md).

Giữ khóa, bản sao dữ liệu và dữ liệu khách hàng ngoài Git. Nếu phát hiện khóa trong Git hoặc log, báo riêng theo [SECURITY.md](SECURITY.md).
