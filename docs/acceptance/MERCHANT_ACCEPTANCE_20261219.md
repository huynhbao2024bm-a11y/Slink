# Nghiệm thu vận hành cửa hàng ngày 19/12/2026

> Cập nhật ngày 26/12. Đã chạy xong 10 luồng trình duyệt còn dở trong báo cáo này. Xem [kết quả mới và giới hạn kiểm thử](../DELIVERY_ROADMAP.md).

## Kết quả sau sửa trên cửa hàng thử

**Tám lỗi tái hiện ở bản #125 đã qua kiểm tra lại trên máy.** Chưa triển khai lên cửa hàng đang hoạt động. GHN trả lời qua máy chủ mô phỏng, SIK và đọc ảnh dùng kết quả dựng sẵn. Các thay đổi tồn, công nợ, thanh toán và sổ quỹ đều chạy qua API Slink và cơ sở dữ liệu thử.

| Mục | Kiểm tra và kết quả |
|---|---|
| GHN-01 | Trên màn hình rộng 390 và 1.440 px, mở lại vẫn đúng môi trường. Lưu thông tin khác giữ nguyên môi trường. Đã thử hủy và đồng ý chuyển sang chế độ thật trong bản thử cách ly. Máy chủ từ chối lệnh chuyển thiếu xác nhận. |
| GHN-02, GHN-03 | Địa chỉ nhận thiếu thông tin bị chặn. Nếu hồ sơ lấy hàng thiếu, yêu cầu gửi đi chỉ định cửa hàng đã đăng ký qua ShopId, bỏ các trường lấy hàng giả. Xem [mẫu tạo đơn GHN](https://api.ghn.vn/home/docs/detail?id=63). Vẫn cần kiểm tra nơi lấy thực tế với hãng. |
| GHN-04 | Đơn 20.000 đ trả trước 5.000 đ được báo phí với mức thu hộ 15.000 đ. Yêu cầu 15.001 đ bị chặn. Sau khi thu đủ, yêu cầu thu hộ thêm 1 đ cũng bị chặn. |
| GHN-05 | Đã giao với phí 22.000 đ, bản tin cũ phí 19.000 đ đến sau không làm lùi trạng thái hay phí. Kiểm tra bản tin trùng, thiếu giờ và cập nhật phí riêng, kể cả về 0 đ. Sử dụng thời điểm và loại sự kiện theo [tài liệu thông báo GHN](https://api.ghn.vn/home/docs/detail?id=84). Giao thành công chưa ghi nhận hãng đã chuyển tiền. |
| SIK-01 | Xem được 12 đề xuất chi. Chọn 11 thì nút duyệt bị khóa. Chọn 10, máy chủ ghi đúng 10 và còn 2 chờ. |
| SIK-02, SIK-03 | Sau khi giá tăng từ 2.000 đ lên 2.500 đ, đề xuất cũ bị từ chối. Sau khi sửa tiếp thành 3.000 đ, hoàn tác lần trước bị chặn và giá vẫn là 3.000 đ. Đề xuất đổi giá cũ thiếu phiên bản cần tạo lại. |

### Kho và dòng tiền

- Nhập 1.500 tờ với tổng 200.000 đ làm giá trị tồn tăng đủ 200.000 đ, dù giá vốn hiển thị làm tròn là 133 đ/tờ. Phiếu mua mới giá khác thêm 300 đ làm tổng giá trị tăng 300 đ. Đơn mua 4 đơn vị nhận hai lần, lần đầu 1 và lần sau 3, làm tiền phải trả tăng đúng 4.000 đ. Gửi lại cùng yêu cầu giữ nguyên số liệu.
- Bán chịu, thu nợ, trả nhà cung cấp, nhận trả hàng rồi chốt ca cho số tiền mặt 51.000 đ, doanh thu thuần 26.000 đ. Sau các lần nhập thêm, phải trả nhà cung cấp 134.300 đ.
- Nhập ảnh trên điện thoại và máy tính mô phỏng với tồn cũ 1 tờ trị giá 1.000 đ, nhập thêm 100 tờ trị giá 200.000 đ. Tồn mới 101 tờ trị giá 201.000 đ, giá vốn bình quân làm tròn 1.990 đ/tờ.
- Từ đề xuất SIK có thể chọn **Chỉ tăng tồn** hoặc **Lập phiếu nhập**. Mở phiếu nháp 7 tờ của hàng có quy đổi 100 tờ/ram giữ đúng 7 tờ và chưa cộng kho. Chỉ khi xác nhận phiếu mua mới ghi tiền và công nợ.
- Giá trị tồn là ước tính theo giá vốn bình quân toàn cửa hàng, làm tròn đến đồng ở từng dòng tồn kho. Khi ngoại tuyến, số ước tính dựa trên các kho đã lưu trên máy. Giá vốn xuất bán vẫn tính theo đơn giá làm tròn. Cần đối chiếu số liệu lịch sử bị nhập sai trước khi sử dụng, vì bản sửa giữ nguyên dữ liệu cũ.

### Bằng chứng và điều kiện trước khi triển khai

- Máy chủ đạt 204/204. Chạy lại riêng 15 kiểm tra tích hợp và SIK sau chỉnh sửa cuối, đều đạt. Kiểm tra trước phát hành trên máy đạt. Bài đối chiếu nghiệp vụ đạt 27/27 trên cả PGlite và PostgreSQL 18.6 cục bộ với tài khoản ứng dụng giới hạn quyền.
- Cụm PostgreSQL thử được tạo riêng và dừng sau khi chạy. Đã áp dụng các bản cập nhật từ đầu, kiểm tra quyền và chạy bộ nghiệm thu PostgreSQL có sẵn, gồm cả bán đồng thời đơn vị cuối, hoàn tác khi gặp hàng hết hạn và phân tách dữ liệu.
- Hai bài trình duyệt GHN và SIK, cùng 9 bài cũ đã chạy lại đều đạt, gồm bố cục, 7 mô hình và 5 vai trò, nhập ảnh, thiết lập, bộ nhớ đệm, gói dịch vụ và một số nghiệp vụ quán ăn, lưu trú và bán sỉ. Mười bài trình duyệt cũ còn vướng thao tác ở ba ngành này chưa được nghiệm thu lại.
- Trước khi triển khai cần sao lưu và xác minh, áp dụng [bản cập nhật dữ liệu](../../server/migrations/20261219140000_merchant_reconciliation.sql), kiểm tra quyền và cấu trúc rồi mới đưa mã mới lên. Chưa thử vận đơn trên GHN thử nghiệm, đối soát tiền từ hãng, nhận dạng ảnh hay hội thoại Gemini thực. Các bước thử bên ngoài được ghi ở cuối báo cáo.

---

## Bản ghi trước khi sửa, giữ để đối chiếu

**Kết luận — Chưa duyệt vận hành tự động GHN và SIK với tiền, hàng thật.** Bán lẻ cơ bản đã qua một vòng đối chiếu trên cửa hàng tạm. Có thể tiếp tục thử có giám sát. Cần xử lý việc tự đổi môi trường GHN và duyệt khoản chi chưa được xem trước khi cho phép thử tích hợp trên cửa hàng có dữ liệu thật.

Bản đối chiếu là `main` tại `4f33b22` (#125). Nhánh nghiệm thu xuất phát từ `57d7d42`, chỉ thêm tài liệu so với bản đó. Lần này chỉ thay đổi bài thử và tài liệu. Không triển khai, sửa cấu hình hay tạo dữ liệu trên cửa hàng đang hoạt động.

### Quyết định ban đầu cho từng việc

| Việc của cửa hàng | Kết luận | Cách dùng trong lúc chờ |
|---|---|---|
| Nhập hàng, bán chịu, thu và trả nợ, nhận trả hàng, chốt quỹ | Đạt kịch bản bán lẻ đã thử | Dùng phiếu nhập, phiếu thu chi và kiểm quỹ cuối ca. |
| Định giá tồn | Chỉ có giá trị ước tính theo giá gần nhất | Giữ phiếu mua và đối chiếu riêng khi giá giữa các đợt khác nhau. |
| Gửi GHN, theo dõi vận đơn và tiền thu hộ | Chưa đạt | Tạm tránh lưu lại cấu hình GHN và gửi vận đơn từ Slink. Đối chiếu trực tiếp với hãng. |
| SIK ghi chi, sửa giá, nhập hàng | Chưa đạt duyệt hàng loạt và xử lý thay đổi chồng nhau | Duyệt từng khoản đã đọc. Kiểm tra giá hiện tại trước khi đổi. Mua hàng có tiền hoặc công nợ phải dùng phiếu nhập. |
| Quán ăn, lưu trú, bán sỉ | Đạt một số tác vụ, còn luồng chưa kiểm chứng | Chạy hết kịch bản mỗi ngành trước khi bàn giao cho khách của ngành đó. |

### Tám tiêu chí chưa đạt ở bản #125

Hai mục đầu cần xử lý trước khi cho nhân viên giao hàng hay duyệt nhiều phiếu chi. Các mục còn lại cần đạt trước khi mở chức năng tương ứng cho khách.

| Mã | Tái hiện và hậu quả | Điều kiện để nghiệm thu lại |
|---|---|---|
| GHN-01 | Ở Cài đặt → Thanh toán, chọn thử nghiệm, lưu thành công rồi tải lại. Cả màn hình rộng 1.440 và 390 px đều hiển thị môi trường thật. Lưu lần nữa gửi `GHN_SANDBOX=false` dù người dùng không đổi. | Lưu và mở lại phải giữ đúng cả hai chế độ. Sửa thông tin khác không được đổi môi trường. Khi chưa xác định được thì chặn tạo đơn. |
| SIK-01 | Lập ba nhóm, mỗi nhóm bốn khoản chi chuyển khoản. Thanh công cụ ghi 12 đề xuất, chỉ 10 thẻ xem được. Nút **Duyệt tất cả** gửi 12 mã và máy chủ xác nhận đủ 12. | Chỉ gửi đúng các khoản người dùng đã có thể kiểm tra và chủ động chọn. Đối chiếu từng mã, số tiền, tổng số sau khi tải lại. |
| GHN-02 | Nhập địa chỉ người nhận chỉ có số nhà và đường. Bản xem phí tự điền TP.HCM dù người dùng chưa cung cấp tỉnh. | Yêu cầu bổ sung hoặc xác nhận địa chỉ còn thiếu trước khi báo giá và tạo đơn. |
| GHN-03 | Cấu hình mã cửa hàng nhưng thiếu số điện thoại và địa chỉ lấy hàng. Slink tự gửi thông tin mặc định cho nơi lấy. | Lấy thông tin đã xác nhận từ hồ sơ hoặc từ hãng. Nếu thiếu phải yêu cầu nhập. |
| GHN-04 | Đơn còn phải thu 10.000 đ, nhập thu hộ 50.000 đ. Slink gửi 50.000 đ tới máy chủ mô phỏng. | Đối chiếu tiền còn phải thu, trả trước, phí người mua chịu và các khoản đã thanh toán. Chặn phần chênh chưa được xác nhận. |
| GHN-05 | Đã giao lúc 05:00 UTC, phí 22.000 đ. Bản tin đang giao lúc 04:00 UTC đến sau làm trạng thái lùi và tiền phí về 19.000 đ. | Giữ trạng thái và phí mới hơn. Thử riêng cập nhật phí, hoàn hàng, sự kiện trùng và sai thứ tự. |
| SIK-02 | Lập hai đề xuất cùng dựa trên giá 2.000 đ. Duyệt 2.500 đ trước rồi duyệt dự thảo cũ 3.000 đ vẫn được chấp nhận ngay. | Khi giá gốc đã thay đổi phải hiện giá mới và yêu cầu xem lại. |
| SIK-03 | Sau hai lần đổi trên, hoàn tác lần đầu kéo giá từ 3.000 đ về 2.000 đ, mất lần sửa mới hơn. | Chỉ hoàn tác khi dữ liệu hiện tại còn khớp kết quả của lần muốn hoàn tác. Nếu có thay đổi mới hơn thì giữ nguyên và báo lý do. |

**Đường dẫn đối chiếu mã**
- [Ẩn giá trị cấu hình](../../server/providers/credentials.js#L150), [xác định chế độ từ chuỗi bị che](../../client/ui/integrations-ui.js#L159) và [lưu biểu mẫu](../../client/settings.js#L145). Chuỗi `true` bị che, giao diện lại kiểm tra phần đuôi để chọn môi trường. Chưa xác định chế độ thực tế của cửa hàng đang dùng.
- [Thông tin lấy và giao hàng](../../server/providers/shipping.js#L142), [tạo vận đơn](../../server/integrations.js#L432) và [cập nhật trạng thái, phí](../../server/integrations.js#L1003).
- [Các mã được gửi](../../client/sik-chat.js#L336), [giới hạn 10 thẻ](../../client/sik-chat.js#L578), [xác nhận giá](../../server/sik-agent.js#L924) và [hoàn tác](../../server/sik-agent.js#L1153).

### Đối chiếu một ngày bán giấy trước khi sửa

Cửa hàng tạm có hai khách riêng biệt. Khách thứ nhất mua chịu 10.000 đ để thử giao hàng. Khoản này vẫn còn nguyên suốt vòng thử. Khách thứ hai mua giấy A4.

| Thao tác | Quan sát sau ghi sổ |
|---|---|
| Mở quỹ 100.000 đ. Nhập một lô 1.500 tờ tổng 200.000 đ, trả tiền mặt 50.000 đ | Tăng 1.500 tờ, còn phải trả 150.000 đ. |
| Bán 10 tờ, mỗi tờ 2.000 đ. Nhận 5.000 đ tiền mặt | Đơn giấy còn nợ 15.000 đ. |
| Thu 15.000 đ qua ngân hàng, trả nhà cung cấp 20.000 đ qua ngân hàng | Trừ đúng đơn giấy. Khách giấy hết nợ. Còn phải trả nhà cung cấp 130.000 đ. |
| Nhận lại hai tờ, nhập lại kho và hoàn tiền mặt 4.000 đ | Còn 1.492 tờ. Doanh số thuần hai đơn 26.000 đ. Tổng phải thu 10.000 đ của khách thứ nhất. |
| Kiểm và chốt quỹ | 100.000 − 50.000 + 5.000 − 4.000 = **51.000 đ**. Máy chủ xác nhận đã đóng ca. |

Đã gửi lại cùng nội dung và mã giao dịch cho các lần nhập, bán, thu nợ, trả nhà cung cấp, trả hàng và chốt quỹ. Kết quả đối chiếu không bị nhân đôi.

#### Hai giới hạn liên quan đến kho

1. **Giá trị tồn ước tính.** Giá một tờ làm tròn còn 133 đ, nên giá trị tồn tăng 199.500 đ cho phiếu 200.000 đ. Khi còn 1.492 tờ, nhập chịu thêm một tờ giá 300 đ. Nợ tăng đúng 300 đ thành 130.300 đ, nhưng giá trị tồn tăng **249.464 đ** vì 1.493 × 300 − 1.492 × 133 = 249.464. [Giá mới nhất](../../server/purchases.js#L223) được dùng cho [toàn bộ số lượng](../../server/stock.js#L83). Chênh lệch nằm ở cách ước tính. Nếu cần giá trị tồn theo chi phí thực, cần chốt phương pháp theo lô hoặc bình quân, giữ phần lẻ và thử cả trả hàng.
2. **Nhập bằng SIK.** Đề xuất chưa duyệt giữ tồn 95. Duyệt và gửi lại chỉ cộng một lần thành 105. Hoàn tác về 95. Trong lúc tồn là 105, số phiếu mua vẫn bằng 0. [Thao tác này](../../server/sik-agent.js#L850) chỉ tăng số lượng và lưu biến động. Cần tách rõ điều chỉnh số lượng và mua từ nhà cung cấp có giá vốn, thanh toán, công nợ.

### Phạm vi và độ tin cậy của lần kiểm tra ban đầu

| Lớp kiểm tra | Kết quả |
|---|---|
| Máy chủ với cơ sở dữ liệu tạm PGlite | 203/203 đạt, không bỏ qua bài nào. Có bán hàng, quỹ, phân bổ nợ, kho, lô, trả hàng, phân quyền, đồng bộ và các tình huống tích hợp mô phỏng. |
| 19 kịch bản trình duyệt có sẵn | 9 hoàn tất. 10 dừng ở bước tìm biểu mẫu hoặc nhãn cũ sau khi đã cập nhật bước chọn ngành. Chưa có kết luận về phần nghiệp vụ phía sau các bước này. |
| Bài đối chiếu mới trên máy chủ và kết xuất cài đặt | 14/21 đạt. Bảy mục cần xem lại gồm GHN-01 đến 05 và SIK-02 đến 03. Hai quan sát về kho được ghi riêng. |
| Hai bài trình duyệt mới | Tái hiện GHN-01 ở hai kích thước và phát hiện thêm SIK-01. Không tính GHN-01 hai lần. |
| Cấu hình đang chạy, chỉ đọc | Render có biến cho Gemini của SIK, Gemini nhập hàng và mã hóa tích hợp. Tại thời điểm kiểm tra, một cửa hàng hoạt động chọn GHN mặc định. Chưa thấy mã vận đơn GHN, sự kiện GHN hoặc phản hồi trợ lý, đề xuất và lượt chạy SIK trong các bảng đã đếm. Chỉ kiểm tra số lượng, không đọc nội dung khách hay giải mã cấu hình. |

**Chín kịch bản hoàn tất** gồm hiển thị và thao tác bán lẻ, điều hướng bảy loại cửa hàng và năm vai trò, đọc phiếu từ ảnh với kết quả giả lập, thiết lập ban đầu, gói dịch vụ, dữ liệu lưu sẵn, xử lý làm lại món, tính giá lưu trú và giá sỉ. Qua màn hình của một vai trò chưa đủ chứng minh toàn bộ tác vụ của vai trò đó.

**Mười kịch bản còn dở** gồm bàn, tách hóa đơn, tùy chọn món, định lượng, hao hụt, lịch phòng, buồng phòng, đổi phòng, chốt ngày và báo giá sỉ. Đi lại trực tiếp trên bản thử đã mở được bàn A1, vào các mục tùy chọn món, định lượng, hao hụt, lịch phòng và ô tìm khách báo giá. Cần cập nhật các thao tác còn lại rồi đối chiếu tiền, tồn và trạng thái cuối.

## Điều kiện kiểm chứng với nhà cung cấp

Không có cửa hàng thử riêng trên dịch vụ đang chạy. Các kịch bản dùng máy chủ Slink cùng dữ liệu tạm, GHN mô phỏng trên máy và câu trả lời SIK soạn sẵn. Không gọi tạo vận đơn thật, không dùng khóa trong hội thoại, không tiêu hạn mức Gemini. Mã 200 trong các bài này chỉ mô tả cách Slink xử lý. Chưa có cơ sở kết luận hãng sẽ nhận đơn, AI hiểu đúng tiếng Việt hoặc cửa hàng hiện tại bị ảnh hưởng.

1. **GHN.** Sau khi sửa các mục trên, tạo cửa hàng thử tách biệt và xác nhận đúng đầu thử nghiệm trước khi gửi dữ liệu giả. Khi có mã cửa hàng, [kiểm tra kết nối](../../server/providers/shipping.js#L75) chỉ gọi danh sách tỉnh thành. Cần xác nhận thông tin nơi lấy, báo phí, tạo vận đơn, nhận mã và thử gửi lại khi mất phản hồi. Sau khi đã lưu mã, bài thử hiện tại chặn tạo lần nữa với HTTP 409, phía mô phỏng chỉ nhận một yêu cầu.
2. **Đối soát giao hàng.** Đăng ký nhận trạng thái đúng môi trường theo [hướng dẫn GHN](https://api.ghn.vn/home/docs/detail?id=84). Xác nhận [cấu hình nhận thông báo của Slink](../../server/integrations.js#L978) trên cửa hàng thử. Thông báo trùng được bỏ qua và giao thành công chưa tự ghi tiền vào quỹ. Cần thử giao thất bại, hoàn hàng, đổi phí, sửa tiền thu hộ, hãng chuyển tiền, đối soát chênh lệch và kiểm tra từng khoản chỉ ghi nhận một lần.
3. **SIK và Gemini.** Chạy yêu cầu tiếng Việt với số tiền, tên hàng gần giống, đơn vị quy đổi, thông tin thiếu và hai nhân viên cùng sửa. Kiểm tra đề xuất, từ chối, xác nhận, hoàn tác và số dư sau khi đăng nhập lại. Ghi độ trễ, số dòng phải sửa và cách xử lý khi mất mạng hoặc hết hạn mức. Đo đọc ảnh phiếu nhập riêng với bộ ảnh mẫu đã bỏ thông tin riêng tư.

## Chạy lại trên máy

Dùng Node 24, các phụ thuộc dự án, Playwright và Chromium. Từ gốc dự án chạy từng lệnh riêng. Kiểm tra từng mã thoát và các dòng báo lỗi. Không cấu hình khóa thật cho bài thử.

```powershell
node --test --test-concurrency=2 "server/test/*.test.js"
node e2e/merchant-acceptance.js
node e2e/ghn-environment-browser.js
node e2e/sik-approval-browser.js
node e2e/purchase-photo.js
node scripts/production-preflight.js
```

Để kiểm tra trên PostgreSQL 18 tạm, dùng `node e2e/merchant-acceptance.js --native` trong phiên thử có `NODE_ENV=test`, `SLINK_ACCEPTANCE_DATABASE` dạng `slink_accept_` kèm 12 ký tự thập lục phân và `APP_DATABASE_URL` của `slink_app` trên `127.0.0.1:5433` trỏ đúng cơ sở dữ liệu tạm đã cập nhật. Tránh dùng dữ liệu của cửa hàng thật.

Bài thử nằm tại [nghiệp vụ liên sổ](../../e2e/merchant-acceptance.js), [lưu cấu hình GHN](../../e2e/ghn-environment-browser.js) và [duyệt chi SIK](../../e2e/sik-approval-browser.js).
