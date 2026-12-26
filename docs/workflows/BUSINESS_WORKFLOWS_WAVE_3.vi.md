# Slink: sổ phòng và tất toán, vòng 3

## Đã làm và đã kiểm trong ca thử

- **Sổ phòng:** ghi tiền phòng từng đêm, phí dịch vụ nhập tay, cọc, khoản thu, khoản hoàn. Phân biệt phí đã ghi, tiền nhận ròng và số còn phải thu. Người thao tác và số phiếu được lưu. Không sửa trực tiếp dòng đã ghi.
- **Cọc và hoàn cọc:** thu cọc trước khi nhận phòng, áp vào số dư, hủy đặt rồi hoàn phần cọc còn thừa; không hoàn quá số đã nhận. Tiền mặt phải qua ca quỹ đang mở, hoàn tiền mặt kiểm đủ tiền trong két. Chuyển khoản ở đây là tiền đã xác nhận thủ công.
- **Ghi đêm đã qua:** chạy theo ngày nghiệp vụ của cửa hàng, tính từ ngày khách thực nhận phòng. Mỗi kỳ ở chỉ có một dòng tiền phòng mỗi đêm. Chạy lại, kể cả hai yêu cầu đồng thời, không ghi đúp. Kỳ nhận và trả cùng ngày tính tối thiểu một đêm trong cấu hình hiện tại.
- **Tất toán và trả phòng:** một giao dịch ghi các đêm còn thiếu, thu đúng số còn phải trả hoặc yêu cầu hoàn khoản thừa, đóng sổ và đưa phòng về cần dọn. Không ghi khi số tiền sai, két chưa mở hoặc sổ đã đóng. Kỳ ở cũ chưa có ngày nhận phòng không bị giả định để tính tiền.
- **Đối soát:** thu/hoàn tạo phiếu ở sổ quỹ Slink với tiền mặt/ngân hàng riêng. Báo cáo nội bộ lưu trú tách tiền phòng, phí dịch vụ, cọc, thu và hoàn. Cọc/thu sổ phòng không được tính lại như doanh thu POS.

### Hai phép kiểm riêng

| Môi trường | Dữ liệu | Kết quả |
|---|---|---|
| PostgreSQL 18.6 thử cô lập, role slink_app | Kỳ ở đã diễn ra 2 đêm × 250.000 ₫, Minibar 80.000 ₫, cọc ngân hàng 200.000 ₫ | Phí 580.000 ₫, thu 380.000 ₫ tiền mặt, còn phải thu 0. Hai yêu cầu ghi đêm chỉ tạo hai dòng tiền phòng; gửi tất toán lại không sinh phiếu thứ hai. Quỹ đầu 100.000 ₫ → 480.000 ₫. |
| Trình duyệt với cửa hàng giả | 1 đêm × 350.000 ₫, Minibar 80.000 ₫, cọc ngân hàng 200.000 ₫ | Phí 430.000 ₫, thu 230.000 ₫ tiền mặt, còn phải thu 0. Quỹ đầu 100.000 ₫ → 330.000 ₫. Phòng chuyển sang cần dọn. |

Trong phép thử hai đêm, ngày nhận phòng trước đó được đặt bằng dữ liệu thử có kiểm soát để chạy qua mốc đêm ngay; hệ thống thật tự ghi bút toán, không chèn kết quả hay phiếu thu giả vào cơ sở dữ liệu ứng dụng. Cả hai ca đều chạy trong môi trường cô lập, không có chuyển tiền thật.

## Mới làm một phần

- **Chốt đêm:** đã ghi tiền phòng các đêm đã qua và chặn trùng; chưa có ngày khóa kế toán, lịch tự động, checklist khách đến/không đến chưa xử lý, quy trình duyệt mở lại kỳ.
- **Tất toán:** ca một khách, một sổ, VND, tiền mặt/chuyển khoản đã xác nhận; chưa sổ tách người trả, trả phòng ghi nợ công ty, thẻ ủy quyền hoặc nhiều loại tiền.
- **Đối soát doanh thu:** đã có báo cáo lưu trú và phiếu thu/hoàn ở sổ quỹ; chưa hợp nhất doanh thu phát sinh lưu trú vào báo cáo lãi/lỗ chung của Slink. Không dùng số thu tiền cọc thay cho doanh thu.
- **Dịch vụ phòng:** nhập tay có tên và giá; chưa tự nhận dòng minibar/kho hoặc nhà hàng, chưa tách thuế và kiểm lượng tiêu hao.

## Chưa làm trong vòng này

- Thuê theo giờ/ngày, giá thời vụ, giữ phòng chưa gán, đặt đoàn, kênh OTA; gia hạn quá kỳ trong trường hợp phòng đã có khách đặt kế tiếp.
- Thuế và hóa đơn điện tử lưu trú, hoàn tiền sau khi sổ đã tất toán, điều chỉnh có duyệt, xuất đối soát đầy đủ và chi tiết quyền theo vị trí lễ tân/kế toán.
- Phần còn lại của nhà hàng và đại lý ngoài những mục ghi ở báo cáo vòng trước; danh sách 294 mã chưa hoàn tất.

## Chưa xác minh

- Cửa hàng thật, tiền thật, ngân hàng/OTA trực tiếp, thiết bị cầm tay và máy in thật; hiệu năng theo quy mô khách sạn lớn, sao lưu/khôi phục nghiệm thu cho sổ mới hoặc yêu cầu tuân thủ/riêng tư khi triển khai.
- Không push mã, không merge vào main và không triển khai production.

## Tái kiểm

- Chuẩn bị dữ liệu giả trong DB thử, bật **Cài đặt → Nghiệp vụ chuyên ngành → Khách sạn**, mở **Lưu trú → Mở sổ phòng**. Mở ca tiền mặt trước khi ghi thu/hoàn bằng tiền mặt.
- `node --test server/test/lodging-folio.test.js server/test/lodging.test.js`
- `node e2e/lodging-browser.js` với Playwright cục bộ. Có thể đặt `SLINK_E2E_SCREENSHOT_DIR`. Để dùng PostgreSQL native, đặt `SLINK_WORKFLOW_NATIVE_URL` cho DB lặp thử trên loopback, role slink_app, tên slink_test_*.
- Bảng `BUSINESS_WORKFLOWS_SCOPE.csv` giữ đủ 294 mã, nguyên tên và trạng thái các vòng; cập nhật riêng những mã đã chạm tới.
