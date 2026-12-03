# Slink — bản đồ tài liệu dự án

Mục đích của thư mục này là giữ hướng sản phẩm, quyết định, bằng chứng và việc tiếp theo qua mọi phiên làm việc. Đọc [`PROJECT_MANDATE.md`](PROJECT_MANDATE.md) trước; đọc tài liệu chuyên môn tương ứng trước khi đổi mã.

## Làm việc trong đội

- [Cách đóng góp](../CONTRIBUTING.md) và [mẫu bàn giao](HANDOFF_TEMPLATE.md).
- [Phân quyền và phát hành](TEAM_OPERATIONS.md).
- [Kênh báo cáo bảo mật](../SECURITY.md).

## Thứ tự đọc bắt buộc

1. [`PROJECT_MANDATE.md`](PROJECT_MANDATE.md) — mục tiêu không được thu nhỏ, cách chọn việc, quy tắc làm và tiêu chuẩn bằng chứng.
2. [`BUILD_CHARTER.md`](BUILD_CHARTER.md) — định nghĩa sản phẩm hoàn chỉnh và các cổng bắt buộc trước khi giao khách.
3. [`DELIVERY_ROADMAP.md`](DELIVERY_ROADMAP.md) — nhật ký bằng chứng và mốc hiện tại. Xem [đánh giá và kế hoạch production](PRODUCTION_ASSESSMENT_20261130.md) để biết thứ tự thực hiện, tiêu chí đạt và cổng đang chặn mở bán.
4. [`PRODUCT.md`](PRODUCT.md) — luồng nghiệp vụ, hành vi giao diện và nghiên cứu sản phẩm; bắt buộc trước khi đổi nghiệp vụ.
5. [`BACKEND_SETUP.md`](BACKEND_SETUP.md) — cách chạy API, cơ sở dữ liệu và giới hạn triển khai.
6. [`DEPLOYMENT.md`](DEPLOYMENT.md) — đóng gói container, chạy migration và các cổng vận hành production.
7. [`COMMERCIAL_READINESS.md`](COMMERCIAL_READINESS.md) — trạng thái, tiêu chí chọn và phụ thuộc của tích hợp thương mại.
8. [`decisions/`](decisions/) — lý do của các quyết định kiến trúc đã ghi nhận.
9. [`OPERATIONAL_REVIEW_KIOTVIET.md`](OPERATIONAL_REVIEW_KIOTVIET.md) — so sánh các quy trình vận hành Slink với hướng dẫn công khai của KiotViet, không so sánh quy mô.

## Mỗi tài liệu tồn tại để làm gì

| Tài liệu | Mục đích | Khi nào cập nhật |
| --- | --- | --- |
| `PROJECT_MANDATE.md` | Giữ nguyên mục tiêu khách hàng thật, cách làm và hàng rào chống gọi nhầm demo là sản phẩm | Khi người dùng đổi mục tiêu hoặc thay đổi quy tắc làm việc đã được họ xác nhận |
| `BUILD_CHARTER.md` | Định nghĩa “hoàn thành” và mọi năng lực/cổng giao khách | Chỉ khi người dùng đổi phạm vi hoặc có bằng chứng làm thay đổi yêu cầu |
| `PRODUCT.md` | Mô tả cách từng luồng phải hoạt động và nguyên tắc giao diện | Khi thêm/đổi luồng nghiệp vụ hoặc có nghiên cứu đáng tin làm đổi quyết định |
| `DELIVERY_ROADMAP.md` | Nhật ký bằng chứng, trạng thái, rủi ro, ưu tiên và phụ thuộc | Sau mỗi thay đổi làm đổi hiện trạng; không nâng trạng thái nếu thiếu bằng chứng |
| `BACKEND_SETUP.md` | Hướng dẫn thiết lập và ranh giới triển khai | Khi đổi runtime, cấu hình, migration, dịch vụ email hoặc cách triển khai |
| `DEPLOYMENT.md` | Quy trình tạo ảnh, migration, health check, secret, backup và rollback | Khi chốt nhà cung cấp hoặc thay đổi release/operations |
| `COMMERCIAL_READINESS.md` | Hiện trạng và phụ thuộc của nhà cung cấp thương mại | Khi lựa chọn hoặc nghiệm thu tích hợp, giá, hợp đồng hoặc cách hỗ trợ |
| `decisions/*.md` | Lưu lựa chọn kiến trúc, căn cứ, đánh đổi và điều kiện xem xét lại | Khi một quyết định quan trọng được chốt hoặc cần thay thế |
| `OPERATIONAL_REVIEW_KIOTVIET.md` | Đánh giá nghiệp vụ hằng ngày và các khoảng trống cần nghiệm thu | Khi có bằng chứng mới về vận hành hoặc nguồn so sánh |

Tài liệu trong thư mục này hỗ trợ công việc; bằng chứng thực tế trong mã nguồn, môi trường chạy, thiết bị và hồ sơ nghiệm thu mới quyết định trạng thái.
