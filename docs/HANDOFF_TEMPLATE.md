# Bàn giao Slink

Lưu bản điền trong nơi nội bộ có phân quyền. Mẫu này dùng cho bàn giao người phụ trách, ca vận hành và phiên triển khai.

| Nội dung | Ghi nhận |
| --- | --- |
| Phạm vi, ngày, người giao và người tiếp nhận | |
| Issue/PR, nhánh, SHA và phần chưa commit | |
| Web, API, database, APK và phiên bản đang chạy | |
| Bằng chứng kiểm thử và phần chưa xác minh | |
| Nơi quản lý quyền và tên biến cấu hình | |
| Công việc đang chặn, người phụ trách, bước tiếp theo | |
| Cách khôi phục và liên hệ khi có sự cố | |

Người tiếp nhận xác nhận truy cập được các môi trường cần thiết, tái hiện được kiểm thử đã ghi và biết ai có quyền phát hành. Giá trị khóa, dữ liệu cửa hàng và bản sao lưu chỉ nằm trong nơi lưu được cấp quyền.
