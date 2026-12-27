# Slink: gộp phiên bàn và thu theo phần món, vòng 4

## Đã làm và đã kiểm

- **Gộp hai phiên chưa có khoản thu:** đưa khách và món của bàn nguồn sang bàn đang mở ở đích; bàn nguồn rảnh. Giữ trạm, ghi chú, trạng thái chế biến và nguồn của món. Món đã gửi không xuất hiện lần nữa trong lệnh gửi mới. Chặn tổng khách vượt sức chứa, bàn đã đổi phiên bản và hai dòng cùng SKU khác giá đã giữ.
- **Tách hóa đơn theo món và số phần đã phục vụ:** có thể chốt một phần của một dòng (ví dụ một trên ba ly), ngay cả khi món khác đang chờ bếp. Chỉ những phần thực thu mới trừ tồn thành phẩm và sinh đơn bán POS. Phần chưa thu còn nguyên ở phiên bàn.
- **Đóng bàn đúng lúc:** khi mọi phần còn tính tiền đã thu, đóng phiên và cho mở bàn lại. Nếu những món chưa thu còn lại đã được hủy hợp lệ, có thể đóng bàn không thu thêm; không sinh thêm đơn bán.
- **Chống trùng:** đặt khóa phiên và kiểm phiên bản khi thu. Hai yêu cầu đồng thời trên cùng phiên bản chỉ một tạo đơn. Gửi lại với đúng khóa lưu trả về chứng từ cũ. Hủy món tại bàn bị chặn nếu dòng đó đã thu một phần hoặc hết.
- **Truy lại từng hóa đơn:** danh sách hiển thị đơn bán, số tiền và chính xác các món/số phần đã tính trong lần thu đó. Phiên bản mới vẫn hiển thị liên kết đơn cũ của các bàn được đóng trước migration.

### Ca đối chứng trình duyệt

| Mốc | Trà trong kho | Cơm trong kho | Còn thu trên A2 |
|---|---:|---:|---:|
| Gộp A1 vào A2, giữ nguyên hai vé bar/bếp | 8 | 8 | 170.000 ₫ |
| Thu tiền mặt 1/3 ly trà | 7 | 8 | 140.000 ₫ |
| Phục vụ cơm và thu 140.000 ₫ qua chuyển khoản đã xác nhận | 5 | 6 | 0 ₫ |

Tiền mặt đầu ca 100.000 ₫, kết thúc ca thử ở mức kỳ vọng 130.000 ₫; 140.000 ₫ chuyển khoản không đưa vào két. Hai hóa đơn POS được lưu riêng. Cơ sở dữ liệu thử dùng dữ liệu giả và không nhận tiền thật.

## Mới làm một phần

- **Gộp bàn/ghép đơn:** hỗ trợ gom vào một bàn đích có sức chứa, không hỗ trợ một phiên chiếm đồng thời hai bàn vật lý, gộp sau khi một bàn đã thu một phần, hoặc gộp qua các bàn chưa đủ điều kiện về giá.
- **Thu một phần:** theo số phần nguyên đã phục vụ, mỗi hóa đơn tách phải thanh toán đủ. Chưa hỗ trợ trả góp trên chính hóa đơn tách, cùng hóa đơn chia đều theo người/chỗ ngồi, hoặc tách món cân theo số lẻ.
- **Đổi/trả:** xử lý qua đơn bán gốc của từng lần thu. Chưa có cơ chế đảo phiên bàn hoặc tự mở lại số phần đã thu sau một lần hoàn/đổi; không hủy trực tiếp dòng đã thu ở màn phục vụ bàn.

## Chưa làm hoặc chưa xác minh

- **Chưa làm trong vòng này:** tích hợp công thức/hao hụt nguyên liệu và topping, máy in bếp, giữ bàn/cọc, KDS tự đồng bộ tức thời hoặc bán theo bàn khi ngoại tuyến. Số tồn kiểm ở ca này là thành phẩm, không phải nguyên liệu.
- **Chưa xác minh:** vận hành tại cơ sở thật, thiết bị quầy/bếp thật, tiền thật, production và tất cả ngoại lệ của 294 mã.
- Mã chưa push, merge hay triển khai production. Main không đổi.

### Tái kiểm

- `node --test server/test/dining-split.test.js server/test/dining.test.js`
- `node e2e/dining-split-browser.js` với Playwright đã cài. Có thể truyền `SLINK_E2E_SCREENSHOT_DIR`.
- Bằng chứng: `16-dining-merged-existing-tickets.png`, `17-dining-split-selection.png`, `18-dining-split-paid-remainder-open.png`, `19-dining-two-receipts-table-free.png`; log trình duyệt, tích hợp PostgreSQL và hồi quy chọn lọc.
- CSV phạm vi giữ nguyên 294 mã. Chỉ cập nhật trạng thái bổ sung vòng 4 cho các mã liên quan; mã không cập nhật không được tính là đã xác minh.
