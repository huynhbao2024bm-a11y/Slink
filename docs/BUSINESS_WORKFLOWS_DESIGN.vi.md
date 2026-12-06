# Slink: Thiết kế chức năng tinh gọn

**7 mô-đun · 32 cụm chức năng · 6 cấu hình vận hành · 294 mục gốc giữ nguyên**

## Quyết định thiết kế

- Làm một lõi dùng chung cho tiền và chứng từ, đơn, tồn, khách hàng và quyền. Mỗi mô hình bật tập chức năng cần dùng; không tạo năm bản POS hoặc năm sổ quỹ.
- Giữ ba luồng riêng mà không thể thay bằng một màn đơn hàng: bàn–bếp, đặt phòng–buồng, và báo giá–giao bán sỉ. Các luồng này dùng chung đối soát và luồng tiền, không dùng chung vòng đời nghiệp vụ.
- Ưu tiên theo mô hình chứ không gọi mọi thứ là bắt buộc. Chẳng hạn FEFO là cốt lõi nếu kho phải quản lý hạn dùng, nhưng không bắt mọi shop quần áo cấu hình lô; đặt bàn không xuất hiện mặc định ở quán chỉ bán mang đi.
- Đây là thiết kế đích, không phải báo cáo 32 cụm đã chạy. Tình trạng kiểm thử cũ giữ nguyên theo từng mã gốc trong phụ lục.

## 1. Nghiệp vụ → cụm

| Cụm | Tên chức năng | Ranh giới phải giữ khi triển khai | Mã cụm cũ |
|---|---|---|---|
| **T** | **Thu chi, thanh toán và báo cáo** | | |
| T01 | Sổ quỹ, phiếu thu/chi và chuyển quỹ | Giữ sổ theo quỹ, chi nhánh và chứng từ; chuyển quỹ có hai vế bằng nhau, không sinh doanh thu/chi phí; khóa kỳ không được che mất bút điều chỉnh. | 01, 55 |
| T02 | Ca, két và lệch kiểm đếm | Lệch ca = tiền đếm − tiền mặt kỳ vọng. Không đưa thu/chi ngân hàng vào két; lệch có lý do và người ghi. | 02 |
| T03 | Doanh thu, thực thu, giá vốn và lãi gộp | Tách doanh thu, tiền thực thu, phải thu và giá vốn; bán nợ, thu nợ, đặt cọc, hủy/trả không được tính hai lần. | 03, 13 |
| T04 | Công nợ, hạn mức và đối chiếu | Phải thu/phải trả tách riêng; có hạn nợ và phân bổ từng chứng từ; thu nợ không ghi thêm doanh thu. | 12, 41, 42, 99 |
| T05 | Thuế, hóa đơn điện tử và điều chỉnh | Tách biên nhận khỏi hóa đơn điện tử; phát hành, điều chỉnh và thay thế gắn chứng từ gốc, chỉ áp dụng theo phạm vi đã xác định. | 15, 17 |
| T06 | Đối soát ngân hàng, thẻ và kênh | Tách QR tạo, yêu cầu thanh toán, tiền đã nhận, phí, khoản chờ và giao dịch lệch; nhận lại thông báo không ghi tiền lần hai. | 71, 75 |
| T07 | Báo cáo, xuất dữ liệu và phân tích | Tổng báo cáo so được với chứng từ theo kỳ/bộ lọc; cấu hình được lát cắt ngành, không tạo sổ doanh thu riêng. | 67, 68, 98 |
| **B** | **Đơn hàng, thanh toán và giao nhận** | | |
| B01 | Đơn POS, nháp, nhận món và biên nhận | Giữ từng giỏ độc lập qua tải lại; mỗi đơn chốt có mã và biên nhận, không coi giỏ nháp hoặc số nhận món là hóa đơn. | 04, 05, 20, 45 |
| B02 | Hủy, đổi, trả, hoàn tiền và hàng lỗi | Hoàn tối đa phần đã thanh toán đủ điều kiện; bám đơn gốc hoặc ngoại lệ có duyệt. Trả hàng hỏng không tự vào tồn bán được. | 06, 35, 43, 60, 89 |
| B03 | Toàn vẹn giao dịch, nhật ký và làm việc đồng thời | Lưu lại ai làm gì; gửi lại hoặc đồng bộ không tăng tiền/trừ kho hai lần; hai thiết bị tranh cùng tài nguyên phải có kết quả xác định. | 07, 46, 50, 65 |
| B04 | Giữ hàng, đặt trước và tiền cọc | Tách giữ hàng, đặt bàn và đặt phòng theo tài nguyên riêng. Cọc có nhận, bù, hoàn và hết hạn; không đồng nhất tiền cọc với doanh thu. | 39, 48, 49 |
| B05 | Soạn hàng, giao từng đợt, COD và đa kênh | Đặt, giữ, soạn, xuất, khách nhận và tiền COD về là các mốc khác nhau; giao 3/5 chỉ ghi nhận 3 đã giao, chính sách hóa đơn độc lập. | 40, 73, 74, 88 |
| B06 | Thanh toán từng phần và nhiều phương thức | Một đơn có thể có nhiều khoản thu; tổng được phân bổ đúng, không vượt số phải thu; không nhầm tách hóa đơn với chia cách thanh toán. | 47 |
| **H** | **Hàng hóa, tồn kho và mua hàng** | | |
| H01 | Danh mục, biến thể, mã hàng và dữ liệu hàng hóa | Một biến thể có định danh, giá, quy cách và tồn riêng; nhập hàng loạt không ghi đè âm thầm; dịch vụ không bịa biến động tồn. | 08, 34, 62, 66, 70, 90, 92 |
| H02 | Tồn khả dụng, kiểm kê, điều chỉnh và bổ sung | Tách tồn hiện có, sẵn bán, giữ, cách ly và đang về; kiểm đếm không đè giao dịch mới. Cảnh báo/đề xuất lấy từ dữ liệu tồn đúng. | 09, 11, 59, 61, 95 |
| H03 | Nhà cung cấp, mua, nhập và trả nhà cung cấp | Phân biệt PO, hàng thực nhận, hỏng/thiếu, hàng trả, công nợ và giá vốn; quy cách, vị trí kho và chi phí nhập không làm tăng số lượng giả. | 10, 56, 57, 91 |
| H04 | Lô, hạn, serial, FEFO và truy vết | Tồn theo từng lô/serial và trạng thái; không bán serial hai lần, không chọn lô quá hạn khi có quy tắc khóa; truy xuôi/ngược. | 44 |
| H05 | Điều chuyển kho và nhận từng phần | Xuất khỏi kho nguồn, tồn đang đi và nhận tại đích phải bảo toàn số lượng. Đổi nguồn phải dùng tồn nguồn mới; giữ lô/serial khi áp dụng. | 58 |
| **C** | **Khách hàng, giá, ưu đãi và quyền** | | |
| C01 | Quyền nhân viên và quyền dữ liệu khách | Quyền theo hành động/chi nhánh/kho, ghi nhật ký. Thu thập tối thiểu; xử lý xuất/chỉnh/xóa và lựa chọn tiếp thị trong phạm vi áp dụng. | 14, 18, 82 |
| C02 | Hồ sơ khách, pháp nhân và lịch sử | Giữ khách lẻ không cần hồ sơ; công ty, người liên hệ, địa điểm và thông tin hóa đơn không bị gộp nhầm. Hợp nhất không làm mất nợ/điểm/đơn. | 16, 36, 64 |
| C03 | Chăm sóc, sau bán và bảo hành | Lịch sử liên hệ, khiếu nại, bảo hành và việc chăm sóc gắn đúng hồ sơ/đơn; chỉ số quay lại không đếm hồ sơ trùng. | 69, 100, 101 |
| C04 | Combo, khuyến mại, điểm và số dư trả trước | Mã giảm, điểm và tiền nạp là ba loại giá trị khác nhau; trả hàng đảo đúng quyền lợi. Combo trừ đúng cấu phần, không dùng tài khoản điểm làm sổ quỹ. | 79, 80, 81 |
| C05 | Chính sách giá và phê duyệt chiết khấu | Xác định giá theo đối tượng, quy cách, bậc số lượng và hiệu lực; vượt quy tắc phải duyệt; giá đã chốt không thay vì sửa bảng giá. | 37, 53, 63, 86 |
| **N** | **Cà phê và nhà hàng: phục vụ và chế biến** | | |
| N01 | Bàn, phiên phục vụ và hóa đơn món | Bàn/phiên, vé chế biến và hóa đơn không phải một đối tượng. Chuyển/gộp/tách không lặp món đã gửi, không mất lượng còn phải thu. | 19, 25, 52, 84 |
| N02 | Tùy chọn món, dị ứng và vận hành bar/bếp | Phát vé đúng trạm và đúng dòng mới; ghi chú, dị ứng, topping và trạng thái món không bị mất; in lại không tạo lệnh pha/chế biến. | 21, 22, 23, 24, 51, 72 |
| N03 | Công thức, sơ chế, tiêu hao và phụ phí | Giữ phiên bản công thức theo size/topping, tính tiêu hao thực và hao hụt. Phụ phí và lịch giá không tự đổi định lượng; phần giá phòng theo mùa vẫn do K01. | 26, 83, 85 |
| **K** | **Khách sạn: đặt phòng, lễ tân và doanh thu lưu trú** | | |
| K01 | Quỹ phòng theo đêm, giá phòng và đặt chỗ | Phòng theo đêm là tài nguyên thời gian, không phải SKU. Tránh bán đúp ngoài chính sách; giữ, sửa, hủy và no-show có lịch sử. | 27, 28, 29 |
| K02 | Lễ tân, buồng phòng và khóa kỹ thuật | Check-in/out, đổi/gia hạn và sạch/bẩn/hỏng có trạng thái riêng. Dữ liệu phục vụ thông báo lưu trú không đồng nghĩa đã gửi. | 30, 31, 54, 94 |
| K03 | Sổ phòng, dịch vụ, chốt đêm và chỉ số | Tiền phòng, cọc, phí, khoản khách/công ty chịu và ủy quyền thẻ được phân biệt. Chạy lại chốt đêm không lặp tiền phòng. | 32, 33, 78, 93 |
| K04 | OTA, đặt đoàn và gói lưu trú | Đặt mới/sửa/hủy từ kênh, allotment và giá phải đi vào cùng quỹ phòng; không coi đồng bộ kênh là đã đối soát tiền đã về. | 76, 77 |
| **D** | **Đại lý: đơn sỉ, hợp đồng và kênh phân phối** | | |
| D01 | Báo giá, hợp đồng, đơn sỉ và cổng đặt | Giữ hiệu lực báo giá, gọi hàng theo hợp đồng và trạng thái đơn sỉ; mua từ nhà cung cấp giao thẳng không tạo nhập kho giả. | 38, 87, 97 |
| D02 | Thưởng, hoa hồng và hiệu quả đại lý | Cơ sở tính thưởng xác định rõ là đơn, đã giao hay đã thu; hoàn trả có đảo và đối chiếu, không sửa hồi tố đơn cũ. | 96 |

## 2. Mô hình → cụm

**Cốt lõi:** bật cho cấu hình vận hành mẫu. **Có điều kiện:** chỉ bật khi có nghiệp vụ, kênh hoặc quy tắc tương ứng. Mục không liệt kê không nằm trên luồng mặc định; không có nghĩa đã xóa khỏi Slink.

### Cà phê quầy

**Cốt lõi:** T01 T02 T03 B01 B02 B03 H01 H02 H03 C01 N02 N03.

**Có điều kiện:** T04 T05 T06 T07 B04 B05 B06 H04 H05 C02 C03 C04 C05 N01.

Nếu có ngồi bàn: bật N01. Nếu chỉ bán đồ đóng gói: N02/N03 chuyển theo điều kiện; nếu pha chế, giữ hai cụm này ở luồng chính.

**Chuỗi nghiệm thu:** Mở ca → gọi đồ uống kèm topping → gửi bar → thanh toán → đối soát tiêu hao → chốt két.

### Nhà hàng phục vụ bàn

**Cốt lõi:** T01 T02 T03 B01 B02 B03 B06 H01 H02 H03 C01 N01 N02 N03.

**Có điều kiện:** T04 T05 T06 T07 B04 B05 H04 H05 C02 C03 C04 C05.

B04 khi giữ bàn/thu cọc; hàng bán theo lô hoặc có hạn đặc thù đi H04.

**Chuỗi nghiệm thu:** Mở bàn → gọi món → gửi bếp → bổ sung → tách hóa đơn → thu tiền → đóng bàn và đối soát.

### Khách sạn / lưu trú

**Cốt lõi:** T01 T03 C01 C02 K01 K02 K03 B03.

**Có điều kiện:** T02 T04 T05 T06 T07 B01 B02 B04 B05 B06 H01 H02 H03 H04 H05 C03 C04 C05 N01 N02 N03 K04.

K04 khi có OTA, đoàn hoặc gói lưu trú. B04 khi có cọc/ứng trước. B01 và cụm N chỉ bật khi khách sạn trực tiếp vận hành POS/quầy ăn uống; đưa phí vào sổ phòng qua K03, không ghi nhận hai lần.

**Chuỗi nghiệm thu:** Giữ phòng → nhận khách → phát sinh minibar → chốt đêm → trả phòng → đối chiếu tiền và quỹ phòng.

### Thời trang

**Cốt lõi:** T01 T02 T03 B01 B02 B03 H01 H02 H03 C01.

**Có điều kiện:** T04 T05 T06 T07 B04 B05 B06 H04 H05 C02 C03 C04 C05.

B04 cho giữ hàng/cọc sửa đồ; H05 khi nhiều kho; B05 cho web/sàn hoặc giao hàng.

**Chuỗi nghiệm thu:** Nhập ma trận size/màu → bán đúng SKU → đổi có chênh lệch → trả sau đổi → đối chiếu tồn và tiền.

### Đại lý / bán sỉ

**Cốt lõi:** T01 T03 T04 B02 B03 B04 B05 H01 H02 H03 C01 C02 C05 D01.

**Có điều kiện:** T02 T05 T06 T07 B01 B06 H04 H05 C03 C04 D02.

D02 khi có thưởng/hoa hồng; T02 chỉ khi có két; H05 khi có điều chuyển nhiều kho.

**Chuỗi nghiệm thu:** Báo giá → đơn sỉ → giữ hàng → giao 3/5 rồi 2/5 → lập chứng từ → đối chiếu phân bổ tiền và công nợ.

### Kho độc lập / kho nội bộ

**Cốt lõi:** H01 H02 H03 C01 B03.

**Có điều kiện:** T01 T03 T04 T07 B02 B04 B05 H04 H05.

H04 trở thành cốt lõi nếu phải truy theo lô/hạn/serial; H05 trở thành cốt lõi nếu có luồng liên kho. Kho không bán trực tiếp không phải bật POS, két hoặc CRM.

**Chuỗi nghiệm thu:** Nhận hàng → kiểm số lượng/lot → điều chuyển → kiểm kê khi có giao dịch → đối chiếu từng mốc tồn.

## 3. Những phần không được gộp thành một trạng thái

| Không đồng nhất | Phần có thể dùng chung |
|---|---|
| Giỏ nháp, bàn đang phục vụ, giữ phòng, đơn sỉ đã duyệt | Tra mã giao dịch, quyền, lịch sử, chứng từ và thanh toán |
| Tồn hàng vật lý, nguyên liệu theo công thức, phòng theo đêm | Quy tắc giữ hoặc giải phóng tài nguyên; mỗi loại giữ sổ riêng |
| Phí dịch vụ, cọc, thẻ đã ủy quyền, tiền đã nhận và doanh thu | Mã tham chiếu và đối soát; mỗi loại có điều kiện ghi nhận riêng |
| Giá, chiết khấu, voucher, điểm và số dư trả trước | Cách trình bày tổng tiền; từng nguồn giảm/trả có quy tắc hoàn riêng |
| Thông báo tạo QR, giao thành công, tiền thực về | Liên kết với đơn; không chuyển trạng thái thay cho nhau |

## 4. Thứ tự triển khai

1. **Nền dùng chung:** chốt giao dịch, tồn và tiền cùng đối chiếu được; giỏ nháp giữ đúng, thao tác gửi lại không ghi trùng, và sổ riêng tiền mặt/ngân hàng. Không mở ngành mới dựa trên việc đã có màn.
2. **Ngành theo luồng trọn vẹn:** thời trang và kho dùng những luồng từng có bằng chứng; FnB chỉ nhận khi vòng bàn hoặc quầy → chế biến → thanh toán → tiêu hao chạy đúng; đại lý chỉ nhận khi giao từng đợt và công nợ khớp chứng từ. Khách sạn có cổng riêng từ đặt phòng đến chốt ngày, không bị đánh đồng với bán dịch vụ tại quầy.
3. **Tích hợp và ngoại lệ:** chỉ mở từng kênh sau chạy thử với môi trường tích hợp phù hợp; kiểm mất mạng, retry, hủy/hoàn, sai giá, giao thiếu, vai trò và số tiền/lượng hàng sau thao tác.

## Phụ lục: đủ 294 mục gốc, không xóa hoặc đổi trạng thái

### T01 · Sổ quỹ, phiếu thu/chi và chuyển quỹ

**Cụm gốc 01 · Mức 1 · Sổ quỹ, phiếu thu/chi và chuyển quỹ**

- **Sổ tiền mặt** · Doanh thu / tài chính · `DT-05` · Có màn hình
- **Sổ ngân hàng** · Doanh thu / tài chính · `DT-06` · Đạt (bản 04/12)
- **Chuyển quỹ cash ↔ bank** · Doanh thu / tài chính · `DT-07` · Có màn hình
- **Phiếu thu / chi có lý do** · Doanh thu / tài chính · `DT-08` · Có màn hình

**Cụm gốc 55 · Mức 3 · Thu chi theo quỹ/chi nhánh và khóa kỳ**

- **Thu/chi theo quỹ và chi nhánh** · Doanh thu / tài chính · `DT-09` · Chưa xác minh
- **Khoá kỳ và mở lại có duyệt** · Doanh thu / tài chính · `DT-20` · Chưa xác minh

### T02 · Ca, két và lệch kiểm đếm

**Cụm gốc 02 · Mức 1 · Mở ca, chốt ca và đối soát két**

- **Mở ca và tiền đầu ca** · Bán hàng · `BH-01` · Đạt (bản 04/12)
- **Chốt ca có kiểm đếm và lý do lệch** · Bán hàng · `BH-29` · Đạt (bản 05/12)
- **Đầu ca / cuối ca / chênh két** · Doanh thu / tài chính · `DT-04` · Đạt (bản 05/12)

### T03 · Doanh thu, thực thu, giá vốn và lãi gộp

**Cụm gốc 03 · Mức 1 · Doanh thu, thực thu và thời điểm ghi nhận**

- **Doanh thu gộp / thuần** · Doanh thu / tài chính · `DT-01` · Một phần (bản 05/12)
- **Tiền bán hàng theo phương thức** · Doanh thu / tài chính · `DT-02` · Một phần (bản 05/12)
- **Tiền thực thu khác doanh thu** · Doanh thu / tài chính · `DT-03` · Chưa xác minh
- **Mốc thời gian giao dịch và thời điểm thu** · Doanh thu / tài chính · `DT-14` · Chưa xác minh

**Cụm gốc 13 · Mức 1 · Giá vốn và lãi gộp cơ bản**

- **Giá vốn / phương pháp định giá** · Kho · `KH-36` · Chưa xác minh
- **Giá vốn bán hàng** · Doanh thu / tài chính · `DT-11` · Chưa xác minh
- **Lãi gộp / hoạt động** · Doanh thu / tài chính · `DT-12` · Có màn hình

### T04 · Công nợ, hạn mức và đối chiếu

**Cụm gốc 12 · Mức 1 · Phải thu và phải trả riêng**

- **Phải thu / phải trả tách sổ** · Doanh thu / tài chính · `DT-10` · Một phần (bản 04/12)

**Cụm gốc 41 · Mức 2 · Bán chịu, hạn nợ và cấu hình hạn mức**

- **Bán ghi nợ** · Đại lý · `DL-21` · Chưa xác minh
- **Hạn thanh toán / hạn mức nợ** · Đại lý · `DL-22` · Có màn hình
- **Bán ghi nợ tại POS** · Bán hàng · `BH-08` · Có màn hình
- **Công nợ khách và lịch sử thu** · Khách hàng · `CRM-09` · Có màn hình
- **Hạn nợ / hạn mức / khóa bán chịu** · Khách hàng · `CRM-10` · Có màn hình

**Cụm gốc 42 · Mức 2 · Thu nợ, phân bổ và đối chiếu công nợ**

- **Thu nợ một phần / phân bổ nhiều hóa đơn** · Đại lý · `DL-23` · Chưa xác minh
- **Tuổi nợ và nợ quá hạn** · Đại lý · `DL-24` · Chưa xác minh
- **Đối chiếu và xác nhận công nợ** · Đại lý · `DL-25` · Chưa xác minh
- **Đối chiếu công nợ theo kỳ** · Khách hàng · `CRM-12` · Chưa xác minh

**Cụm gốc 99 · Mức 5 · Nhắc nợ và phân tích tuổi nợ khách lẻ**

- **Tuổi nợ và nhắc nợ** · Khách hàng · `CRM-11` · Chưa xác minh

### T05 · Thuế, hóa đơn điện tử và điều chỉnh

**Cụm gốc 15 · Mức 1 · Thuế theo chứng từ**

- **Thuế suất / giá đã gồm thuế** · Hàng hóa · `HH-15` · Chưa xác minh
- **Thuế theo chứng từ** · Doanh thu / tài chính · `DT-17` · Chưa xác minh

**Cụm gốc 17 · Mức 2 · Hóa đơn điện tử khi thuộc diện áp dụng**

- **HĐĐT khởi tạo từ máy tính tiền** · Bán hàng · `BH-31` · Chưa xác minh
- **HĐĐT điều chỉnh / thay thế** · Bán hàng · `BH-32` · Chưa xác minh

### T06 · Đối soát ngân hàng, thẻ và kênh

**Cụm gốc 71 · Mức 4 · QR động, thẻ và đối soát thanh toán**

- **QR động gắn mã và số tiền** · Bán hàng · `BH-04` · Chưa xác minh
- **Ngân hàng báo có và tự ghép** · Bán hàng · `BH-05` · Chưa xác minh
- **Thanh toán thẻ qua thiết bị** · Bán hàng · `BH-06` · Chưa xác minh
- **Đối soát QR / thẻ / ngân hàng** · Doanh thu / tài chính · `DT-18` · Chưa xác minh

**Cụm gốc 75 · Mức 4 · Đối soát kênh, COD, ứng dụng đồ ăn và hoa hồng OTA**

- **Đối soát app giao đồ ăn** · Cà phê · `CA-32` · Chưa xác minh
- **Đối soát OTA / sàn / COD** · Doanh thu / tài chính · `DT-19` · Chưa xác minh
- **Hoa hồng OTA / đại lý** · Khách sạn · `KS-34` · Chưa xác minh

### T07 · Báo cáo, xuất dữ liệu và phân tích

**Cụm gốc 67 · Mức 3 · Báo cáo vận hành theo món/SKU/khách/ca/chi nhánh**

- **Giá vốn/biên lợi nhuận từng ly** · Cà phê · `CA-26` · Chưa xác minh
- **Tổng hợp theo ca/khu/bàn** · Nhà hàng · `NH-30` · Chưa xác minh
- **Báo cáo theo mẫu/size/màu** · Thời trang · `TT-23` · Chưa xác minh
- **Báo cáo theo sản phẩm/nhóm/khách** · Doanh thu / tài chính · `DT-15` · Chưa xác minh
- **Báo cáo theo chi nhánh/ca/nhân viên** · Doanh thu / tài chính · `DT-16` · Chưa xác minh
- **Tổng hợp điều hành có định nghĩa chỉ tiêu** · Doanh thu / tài chính · `DT-23` · Một phần (bản 05/12)

**Cụm gốc 68 · Mức 3 · Xuất báo cáo tới chứng từ và dữ liệu kế toán**

- **Xuất CSV/XLSX và truy xuống chứng từ** · Doanh thu / tài chính · `DT-21` · Một phần (bản 04/12)
- **Xuất hoặc tích hợp kế toán** · Doanh thu / tài chính · `DT-22` · Có màn hình

**Cụm gốc 98 · Mức 5 · Báo cáo lãi/lỗ theo kho/kênh và ngân sách**

- **Báo cáo lãi lỗ theo kênh/kho** · Doanh thu / tài chính · `DT-13` · Chưa xác minh
- **Dự báo/ngân sách và so thực tế** · Doanh thu / tài chính · `DT-24` · Chưa xác minh

### B01 · Đơn POS, nháp, nhận món và biên nhận

**Cụm gốc 04 · Mức 1 · Bán tại quầy và thu tiền**

- **Đơn tại quầy, thu tiền ngay** · Cà phê · `CA-01` · Đạt (bản 05/12)
- **Bán tiền mặt và tính tiền thừa** · Bán hàng · `BH-02` · Một phần (bản 05/12)
- **Chuyển khoản / QR tĩnh xác nhận tay** · Bán hàng · `BH-03` · Chưa xác minh
- **Bán khách lẻ không cần hồ sơ** · Khách hàng · `CRM-01` · Đạt (bản 05/12)

**Cụm gốc 05 · Mức 1 · Tra đơn và chứng từ bán hàng**

- **Danh sách/tra cứu đơn** · Bán hàng · `BH-17` · Có màn hình
- **Phiếu bán / in / gửi lại** · Bán hàng · `BH-18` · Một phần (bản 05/12)

**Cụm gốc 20 · Mức 2 · Loại đơn mang đi và số nhận món**

- **Đơn mang đi** · Cà phê · `CA-03` · Chưa xác minh
- **Số thứ tự gọi món** · Cà phê · `CA-05` · Chưa thấy đường thao tác

**Cụm gốc 45 · Mức 3 · Giữ và khôi phục giỏ nháp**

- **Hoãn đơn và tiếp tục** · Cà phê · `CA-19` · Một phần (bản 05/12)
- **Giữ một đơn nháp** · Bán hàng · `BH-09` · Một phần (bản 05/12)
- **Giữ và khôi phục nhiều giỏ nháp** · Bán hàng · `BH-10` · Một phần (bản 05/12)

### B02 · Hủy, đổi, trả, hoàn tiền và hàng lỗi

**Cụm gốc 06 · Mức 1 · Hủy đơn, trả hàng và hoàn tiền**

- **Hủy đơn chưa thu** · Bán hàng · `BH-20` · Chưa xác minh
- **Điều chỉnh đơn đã thu** · Bán hàng · `BH-21` · Chưa xác minh
- **Trả một phần theo đơn gốc** · Bán hàng · `BH-22` · Một phần (bản 04/12)
- **Hoàn tiền đúng phương thức** · Bán hàng · `BH-23` · Một phần (bản 04/12)

**Cụm gốc 35 · Mức 2 · Đổi hàng thời trang và hoàn sau đổi**

- **Đổi cùng giá** · Thời trang · `TT-11` · Đạt (bản 04/12)
- **Đổi sang hàng đắt hơn** · Thời trang · `TT-12` · Chưa xác minh
- **Đổi sang hàng rẻ hơn** · Thời trang · `TT-13` · Chưa xác minh
- **Trả sau khi đã đổi** · Thời trang · `TT-14` · Đạt (bản 04/12)
- **Đổi hàng chênh lệch** · Bán hàng · `BH-24` · Chưa xác minh

**Cụm gốc 43 · Mức 2 · Điều chỉnh, trả và hoàn hàng đại lý**

- **Trả hàng / giảm trừ / hoàn tiền đại lý** · Đại lý · `DL-26` · Chưa xác minh

**Cụm gốc 60 · Mức 3 · Hàng trả bẩn/hỏng và kho cách ly**

- **Chuyển kho hàng trả / cách ly** · Kho · `KH-30` · Chưa xác minh
- **Hàng trả bẩn/hỏng** · Thời trang · `TT-17` · Chưa xác minh

**Cụm gốc 89 · Mức 4 · Trả không hóa đơn / ở chi nhánh khác**

- **Trả không có hóa đơn** · Thời trang · `TT-15` · Chưa xác minh
- **Trả hàng ở chi nhánh khác** · Thời trang · `TT-16` · Chưa xác minh

### B03 · Toàn vẹn giao dịch, nhật ký và làm việc đồng thời

**Cụm gốc 07 · Mức 1 · Chống ghi trùng khi thử lại**

- **Chống ghi đơn trùng khi retry** · Bán hàng · `BH-15` · Chưa xác minh

**Cụm gốc 46 · Mức 3 · Bán ngoại tuyến và xử lý xung đột**

- **Bán offline và đồng bộ** · Bán hàng · `BH-14` · Đạt (bản 04/12)
- **Giải quyết xung đột tồn offline** · Bán hàng · `BH-16` · Chưa xác minh
- **Bàn vẫn phục vụ khi mất mạng** · Nhà hàng · `NH-27` · Chưa xác minh

**Cụm gốc 50 · Mức 3 · Đồng thời phục vụ ở nhiều thiết bị**

- **Nhiều thiết bị đồng thời** · Nhà hàng · `NH-29` · Chưa xác minh

**Cụm gốc 65 · Mức 3 · Ghi chú và nhật ký thay đổi đơn**

- **Ghi chú/nhãn/lịch sử thao tác đơn** · Bán hàng · `BH-25` · Chưa xác minh

### B04 · Giữ hàng, đặt trước và tiền cọc

**Cụm gốc 39 · Mức 2 · Giữ hàng theo đơn và ưu tiên tồn**

- **Giữ hàng theo đơn / khách** · Kho · `KH-33` · Chưa xác minh
- **Giữ tồn theo đơn ưu tiên** · Đại lý · `DL-13` · Chưa xác minh

**Cụm gốc 48 · Mức 3 · Đặt trước, đặt bàn và quản lý lịch**

- **Đơn giao / đặt trước** · Cà phê · `CA-04` · Có màn hình
- **Đặt bàn theo giờ** · Nhà hàng · `NH-03` · Chưa thấy đường thao tác
- **Đổi lịch / hủy / no-show** · Nhà hàng · `NH-05` · Chưa xác minh
- **Danh sách chờ / khách vãng lai** · Nhà hàng · `NH-06` · Chưa xác minh
- **Đặt trước / chốt sau giữ tồn** · Bán hàng · `BH-11` · Chưa xác minh

**Cụm gốc 49 · Mức 3 · Cọc, ứng trước và phân bổ**

- **Cọc đặt bàn** · Nhà hàng · `NH-04` · Chưa xác minh
- **Đặt cọc và đặt cọc bổ sung** · Khách sạn · `KS-09` · Chưa xác minh
- **Cọc / ứng trước** · Đại lý · `DL-20` · Chưa xác minh
- **Giữ hàng / cọc sửa đồ** · Thời trang · `TT-21` · Chưa xác minh

### B05 · Soạn hàng, giao từng đợt, COD và đa kênh

**Cụm gốc 40 · Mức 2 · Giao đợt, soạn hàng và chứng từ giao**

- **Soạn / đóng gói / bàn giao** · Kho · `KH-34` · Chưa xác minh
- **Giao một phần / giao nhiều đợt** · Đại lý · `DL-14` · Chưa xác minh
- **Lệnh soạn / phiếu giao / xác nhận nhận** · Đại lý · `DL-16` · Chưa xác minh

**Cụm gốc 73 · Mức 4 · Đơn giao hàng, COD và xử lý giao lỗi**

- **Luồng bán giao hàng** · Bán hàng · `BH-26` · Có màn hình
- **COD / phí ship / đối soát shipper** · Bán hàng · `BH-27` · Chưa xác minh
- **Đổi địa chỉ, giao thất bại, trả hàng** · Đại lý · `DL-18` · Chưa xác minh

**Cụm gốc 74 · Mức 4 · Đơn đa kênh và ánh xạ SKU**

- **Đơn app giao đồ ăn** · Cà phê · `CA-31` · Chưa xác minh
- **Đơn từ web/sàn và tại quầy** · Thời trang · `TT-22` · Chưa xác minh
- **Mapping SKU đa kênh** · Hàng hóa · `HH-20` · Chưa xác minh
- **Đơn đa kênh và chống trùng** · Bán hàng · `BH-28` · Chưa xác minh

**Cụm gốc 88 · Mức 4 · Xuất nhiều kho và hóa đơn theo lượng đặt/giao**

- **Chọn nhiều kho xuất cho một đơn** · Đại lý · `DL-15` · Chưa xác minh
- **Hóa đơn theo đặt hay theo đã giao** · Đại lý · `DL-19` · Chưa xác minh

### B06 · Thanh toán từng phần và nhiều phương thức

**Cụm gốc 47 · Mức 3 · Thanh toán hỗn hợp và từng phần**

- **Thanh toán một phần trước** · Nhà hàng · `NH-23` · Chưa xác minh
- **Thanh toán hỗn hợp cho bàn** · Nhà hàng · `NH-24` · Chưa xác minh
- **Thanh toán hỗn hợp** · Bán hàng · `BH-07` · Có màn hình

### H01 · Danh mục, biến thể, mã hàng và dữ liệu hàng hóa

**Cụm gốc 08 · Mức 1 · Danh mục và tra cứu hàng hóa**

- **Mã SKU duy nhất trong phạm vi** · Hàng hóa · `HH-01` · Một phần (bản 04/12)
- **Tên, mô tả, nhóm / phân nhóm** · Hàng hóa · `HH-02` · Chưa xác minh
- **Đơn vị tồn/bán/mua** · Hàng hóa · `HH-07` · Chưa xác minh
- **Hàng tồn / dịch vụ không tồn** · Hàng hóa · `HH-08` · Chưa xác minh
- **Ẩn/ngừng bán thay vì xóa lịch sử** · Hàng hóa · `HH-18` · Chưa xác minh
- **Tìm tên, SKU, barcode** · Hàng hóa · `HH-21` · Một phần (bản 04/12)

**Cụm gốc 34 · Mức 2 · Biến thể, SKU, giá và tồn size/màu**

- **Biến thể theo thuộc tính** · Hàng hóa · `HH-09` · Đạt (bản 04/12)
- **Thuộc tính size/màu** · Thời trang · `TT-01` · Đạt (bản 04/12)
- **SKU / mã vạch từng biến thể** · Thời trang · `TT-02` · Đạt (bản 04/12)
- **Giá bán theo biến thể** · Thời trang · `TT-04` · Chưa xác minh
- **Giá nhập theo biến thể** · Thời trang · `TT-05` · Chưa xác minh
- **Tồn theo size/màu và kho** · Thời trang · `TT-06` · Một phần (bản 04/12)

**Cụm gốc 62 · Mức 3 · Mã vạch, tem và thiết bị quầy/kho**

- **Tem mã vạch / quét tại quầy** · Thời trang · `TT-09` · Có màn hình
- **Nhiều mã vạch một mặt hàng** · Hàng hóa · `HH-05` · Chưa xác minh
- **Sinh mã / in tem / mã nhà sản xuất** · Hàng hóa · `HH-06` · Có màn hình
- **Máy quét / máy in nhiệt / két** · Bán hàng · `BH-19` · Chưa xác minh
- **Quét mã / tem / pallet** · Kho · `KH-38` · Có màn hình

**Cụm gốc 66 · Mức 3 · Quản lý trùng hàng hóa, đổi mã và hợp nhất**

- **Đổi mã / hợp nhất bản ghi** · Hàng hóa · `HH-19` · Chưa xác minh
- **Phát hiện và xử lý sản phẩm trùng** · Hàng hóa · `HH-22` · Chưa xác minh

**Cụm gốc 70 · Mức 3 · Ảnh sản phẩm, màu và SKU**

- **Ảnh sản phẩm** · Hàng hóa · `HH-04` · Chưa xác minh
- **Ảnh theo màu / thông tin SKU** · Thời trang · `TT-03` · Chưa xác minh

**Cụm gốc 90 · Mức 4 · Tìm size ở chi nhánh khác và quản lý hàng theo mùa**

- **Mùa hàng / bộ sưu tập / nhãn** · Thời trang · `TT-08` · Chưa xác minh
- **Tìm thay thế khi hết size** · Thời trang · `TT-10` · Chưa xác minh

**Cụm gốc 92 · Mức 4 · Nhập, sửa hàng loạt và nhập tồn theo ma trận**

- **Nhập tồn bằng ma trận** · Thời trang · `TT-07` · Một phần (bản 04/12)
- **Nhập hàng hóa hàng loạt** · Hàng hóa · `HH-16` · Có màn hình
- **Chỉnh sửa hàng loạt** · Hàng hóa · `HH-17` · Chưa xác minh
- **Nhập/xuất khách theo quyền** · Khách hàng · `CRM-25` · Chưa xác minh

### H02 · Tồn khả dụng, kiểm kê, điều chỉnh và bổ sung

**Cụm gốc 09 · Mức 1 · Tồn đầu, tồn khả dụng và chặn âm kho**

- **Tồn sổ / khả dụng / đã giữ / đang về** · Kho · `KH-03` · Chưa xác minh
- **Tồn đầu kỳ có chứng từ** · Kho · `KH-04` · Một phần (bản 04/12)
- **Kiểm âm kho** · Kho · `KH-05` · Chưa xác minh

**Cụm gốc 11 · Mức 1 · Kiểm kê, điều chỉnh và thẻ kho**

- **Kiểm kê toàn bộ** · Kho · `KH-24` · Một phần (bản 04/12)
- **Xuất điều chỉnh hủy/mất/tiêu hủy** · Kho · `KH-28` · Chưa xác minh
- **Thẻ kho và đối chiếu tồn cuối kỳ** · Kho · `KH-35` · Một phần (bản 04/12)

**Cụm gốc 59 · Mức 3 · Kiểm kê khi đang bán, kiểm luân phiên và duyệt lệch**

- **Kiểm kê luân phiên / kiểm mù** · Kho · `KH-25` · Chưa xác minh
- **Giao dịch phát sinh trong khi đếm** · Kho · `KH-26` · Chưa xác minh
- **Duyệt lệch kiểm kê** · Kho · `KH-27` · Chưa xác minh

**Cụm gốc 61 · Mức 3 · Ngưỡng tồn và thông tin nhà cung cấp mặc định**

- **Ngưỡng tồn thấp / tồn an toàn** · Kho · `KH-31` · Có màn hình
- **Thương hiệu và nhà cung cấp mặc định** · Hàng hóa · `HH-03` · Chưa xác minh

**Cụm gốc 95 · Mức 5 · Đề xuất mua bổ sung, tuổi tồn và vòng quay**

- **Tự đề xuất bổ sung hàng** · Kho · `KH-32` · Chưa xác minh
- **Báo cáo tuổi tồn / vòng quay / tồn chết** · Kho · `KH-37` · Chưa xác minh

### H03 · Nhà cung cấp, mua, nhập và trả nhà cung cấp

**Cụm gốc 10 · Mức 1 · Nhà cung cấp và nhập hàng trực tiếp**

- **Thiết lập nhà cung cấp** · Kho · `KH-06` · Có màn hình
- **Nhập tức thời không PO** · Kho · `KH-09` · Đạt (bản 04/12)

**Cụm gốc 56 · Mức 3 · Đặt mua, duyệt, nhận theo đợt và xử lý chênh lệch**

- **Đặt mua hàng** · Kho · `KH-07` · Có màn hình
- **Duyệt PO** · Kho · `KH-08` · Chưa xác minh
- **Nhận PO theo nhiều đợt** · Kho · `KH-10` · Chưa xác minh
- **Nhận thừa/thiếu/hỏng** · Kho · `KH-11` · Chưa xác minh

**Cụm gốc 57 · Mức 3 · Quy cách nhập hàng và trả nhà cung cấp**

- **Nhập nhiều quy cách** · Kho · `KH-13` · Chưa xác minh
- **Trả nhà cung cấp** · Kho · `KH-29` · Có màn hình

**Cụm gốc 91 · Mức 4 · Kệ/ô lưu trữ và chi phí nhập phân bổ**

- **Vị trí kệ / ô trong kho** · Kho · `KH-02` · Chưa xác minh
- **Chi phí nhập phân bổ** · Kho · `KH-12` · Chưa xác minh

### H04 · Lô, hạn, serial, FEFO và truy vết

**Cụm gốc 44 · Mức 2 · Theo dõi lô/hạn/serial, khóa hàng hết hạn và truy vết**

- **Hàng theo lô/hạn/serial** · Hàng hóa · `HH-12` · Một phần (bản 04/12)
- **Sổ lô và hạn dùng** · Kho · `KH-14` · Có màn hình
- **Xuất FEFO** · Kho · `KH-15` · Chưa xác minh
- **Khóa hàng quá hạn / cách ly** · Kho · `KH-16` · Chưa xác minh
- **Truy vết lô hai chiều** · Kho · `KH-17` · Chưa xác minh
- **Quản lý serial** · Kho · `KH-18` · Đạt (bản 04/12)

### H05 · Điều chuyển kho và nhận từng phần

**Cụm gốc 58 · Mức 3 · Tạo kho và điều chuyển liên kho**

- **Tạo kho / điểm lưu trữ** · Kho · `KH-01` · Đạt (bản 04/12)
- **Phiếu chuyển kho** · Kho · `KH-19` · Đạt (bản 04/12)
- **Nhận chuyển từng phần** · Kho · `KH-20` · Đạt (bản 04/12)
- **Đổi nguồn trong phiếu** · Kho · `KH-21` · Lỗi (bản 04/12)
- **Hủy hoặc hoàn chuyển đang đi** · Kho · `KH-22` · Chưa xác minh
- **Chuyển giữ nguyên lô/serial** · Kho · `KH-23` · Chưa xác minh
- **Đối chiếu điều chuyển và kiểm kê theo size** · Thời trang · `TT-24` · Chưa xác minh

### C01 · Quyền nhân viên và quyền dữ liệu khách

**Cụm gốc 14 · Mức 1 · Quyền theo vai trò, quầy và kho**

- **Chi nhánh, quầy và phân quyền** · Bán hàng · `BH-30` · Có màn hình
- **Quyền xem giá vốn và kho được giao** · Kho · `KH-39` · Có màn hình

**Cụm gốc 18 · Mức 2 · Quyền truy cập, chỉnh sửa và xóa dữ liệu khách**

- **Xuất/truy cập/chỉnh sửa dữ liệu khách** · Khách hàng · `CRM-23` · Chưa xác minh
- **Ẩn/xóa dữ liệu khách có kiểm soát** · Khách hàng · `CRM-24` · Chưa xác minh

**Cụm gốc 82 · Mức 4 · Lưu đồng ý tiếp thị và rút đồng ý khi tiếp thị**

- **Đồng ý nhận marketing, rút đồng ý** · Khách hàng · `CRM-22` · Chưa xác minh

### C02 · Hồ sơ khách, pháp nhân và lịch sử

**Cụm gốc 16 · Mức 1 · Hồ sơ khách và gắn khách vào đơn**

- **Tạo/sửa/tìm hồ sơ khách** · Khách hàng · `CRM-02` · Một phần (bản 05/12)
- **Gắn khách vào giỏ / đơn** · Khách hàng · `CRM-05` · Có màn hình

**Cụm gốc 36 · Mức 2 · Hồ sơ pháp nhân và đại lý**

- **Hồ sơ đại lý / pháp nhân** · Đại lý · `DL-01` · Có màn hình
- **Khách tổ chức và MST** · Khách hàng · `CRM-03` · Có màn hình

**Cụm gốc 64 · Mức 3 · Bộ lọc, lịch sử và hợp nhất hồ sơ khách**

- **Trùng số điện thoại / hợp nhất** · Khách hàng · `CRM-04` · Chưa xác minh
- **Lịch sử mua/đổi trả đa chi nhánh** · Khách hàng · `CRM-06` · Chưa xác minh
- **Nhãn/nhóm khách** · Khách hàng · `CRM-07` · Chưa xác minh
- **Phân khúc động / lưu bộ lọc** · Khách hàng · `CRM-08` · Có màn hình

### C03 · Chăm sóc, sau bán và bảo hành

**Cụm gốc 69 · Mức 3 · Hỗ trợ sau bán, khiếu nại và bảo hành**

- **Khiếu nại và sau bán** · Khách hàng · `CRM-20` · Chưa xác minh
- **Bảo hành theo số serial** · Khách hàng · `CRM-21` · Đạt (bản 04/12)

**Cụm gốc 100 · Mức 5 · Chăm sóc, lịch hẹn và quản lý cơ hội**

- **Lịch sử chăm sóc và ghi chú** · Khách hàng · `CRM-17` · Chưa xác minh
- **Việc gọi lại / lịch hẹn** · Khách hàng · `CRM-18` · Chưa xác minh
- **Khách tiềm năng và pipeline B2B** · Khách hàng · `CRM-19` · Chưa xác minh

**Cụm gốc 101 · Mức 5 · Chỉ số mua lại và giá trị vòng đời khách**

- **Chỉ số quay lại / giá trị vòng đời** · Khách hàng · `CRM-26` · Chưa xác minh

### C04 · Combo, khuyến mại, điểm và số dư trả trước

**Cụm gốc 79 · Mức 4 · Combo và chương trình giảm/tặng**

- **Combo đồ uống + bánh** · Cà phê · `CA-12` · Chưa xác minh
- **Combo / bộ sản phẩm** · Hàng hóa · `HH-10` · Chưa xác minh
- **Giảm giá theo bộ sưu tập / mùa** · Thời trang · `TT-18` · Chưa xác minh
- **Giảm theo mua bộ / ngưỡng** · Thời trang · `TT-19` · Chưa xác minh
- **Hàng tặng / khuyến mại kèm đơn** · Đại lý · `DL-12` · Chưa xác minh

**Cụm gốc 80 · Mức 4 · Mã giảm giá và thẻ/ví trả trước**

- **Voucher mã cố định/phần trăm** · Bán hàng · `BH-13` · Có màn hình
- **Voucher / thẻ quà** · Thời trang · `TT-20` · Chưa xác minh
- **Ví trả trước / thẻ quà tặng** · Cà phê · `CA-30` · Chưa xác minh
- **Voucher riêng cho khách** · Khách hàng · `CRM-16` · Chưa xác minh

**Cụm gốc 81 · Mức 4 · Điểm thưởng, đổi thưởng, đảo điểm và hết hạn**

- **Điểm thưởng / đổi món** · Cà phê · `CA-29` · Có màn hình
- **Điểm thưởng và hạng** · Khách hàng · `CRM-13` · Có màn hình
- **Hoàn/đảo điểm khi trả** · Khách hàng · `CRM-14` · Chưa xác minh
- **Hết hạn điểm / sử dụng chéo chi nhánh** · Khách hàng · `CRM-15` · Chưa xác minh

### C05 · Chính sách giá và phê duyệt chiết khấu

**Cụm gốc 37 · Mức 2 · Bảng giá sỉ, số lượng tối thiểu và chiết khấu đại lý**

- **Bảng giá theo đại lý/nhóm** · Đại lý · `DL-03` · Chưa xác minh
- **Giá bậc thang theo số lượng** · Đại lý · `DL-04` · Chưa xác minh
- **MOQ / bội số đặt / quy cách** · Đại lý · `DL-05` · Chưa xác minh
- **Chiết khấu thương mại trên dòng/đơn** · Đại lý · `DL-10` · Chưa xác minh

**Cụm gốc 53 · Mức 3 · Giá theo khung giờ và mùa**

- **Món theo khung giờ** · Cà phê · `CA-13` · Chưa xác minh
- **Giá theo ngày trong tuần/mùa/lễ** · Khách sạn · `KS-05` · Chưa xác minh

**Cụm gốc 63 · Mức 3 · Kiểm giá, duyệt chiết khấu và lịch sử giá**

- **Kiểm giá và quyền giảm giá** · Bán hàng · `BH-12` · Có màn hình
- **Duyệt ngoại lệ giá/chiết khấu** · Đại lý · `DL-09` · Chưa xác minh
- **Lịch sử thay giá và thời điểm hiệu lực** · Hàng hóa · `HH-13` · Chưa xác minh

**Cụm gốc 86 · Mức 4 · Nhiều bảng giá, điểm nhận và người mua đại lý**

- **Nhiều bảng giá / từng chi nhánh** · Hàng hóa · `HH-14` · Chưa xác minh
- **Nhiều địa điểm hoặc người mua / đại lý** · Đại lý · `DL-02` · Chưa xác minh

### N01 · Bàn, phiên phục vụ và hóa đơn món

**Cụm gốc 19 · Mức 2 · Mở, chuyển, gộp và đóng bàn**

- **Đơn dùng tại chỗ** · Cà phê · `CA-02` · Chưa thấy đường thao tác
- **Sơ đồ khu vực và bàn** · Nhà hàng · `NH-01` · Chưa thấy đường thao tác
- **Mở bàn theo số khách** · Nhà hàng · `NH-02` · Chưa thấy đường thao tác
- **Gộp bàn** · Nhà hàng · `NH-07` · Chưa thấy đường thao tác
- **Chuyển bàn** · Nhà hàng · `NH-08` · Chưa thấy đường thao tác
- **Bàn đã đóng hết phiên** · Nhà hàng · `NH-26` · Chưa xác minh

**Cụm gốc 25 · Mức 2 · Ghép/tách hóa đơn món và in tạm tính**

- **Ghép đơn độc lập** · Nhà hàng · `NH-09` · Chưa xác minh
- **Tách đơn theo món/số lượng** · Nhà hàng · `NH-10` · Chưa thấy đường thao tác
- **In tạm tính khác hóa đơn** · Nhà hàng · `NH-25` · Chưa xác minh

**Cụm gốc 52 · Mức 3 · Phục vụ theo đợt và phối hợp ra món**

- **Điều phối ra món / gom nhiều trạm** · Nhà hàng · `NH-16` · Chưa xác minh
- **Phục vụ một phần** · Nhà hàng · `NH-17` · Chưa xác minh

**Cụm gốc 84 · Mức 4 · Giá theo trọng lượng, set menu và chia tiền theo chỗ**

- **Tách đồng giá / theo chỗ ngồi** · Nhà hàng · `NH-11` · Chưa xác minh
- **Giá theo trọng lượng** · Nhà hàng · `NH-20` · Chưa xác minh
- **Thực đơn tiệc / set menu** · Nhà hàng · `NH-21` · Chưa xác minh

### N02 · Tùy chọn món, dị ứng và vận hành bar/bếp

**Cụm gốc 21 · Mức 2 · Tùy chọn món, kích cỡ và ghi chú chế biến**

- **Kích cỡ đồ uống** · Cà phê · `CA-06` · Chưa xác minh
- **Nhóm tùy chọn một lựa chọn** · Cà phê · `CA-07` · Chưa xác minh
- **Topping nhiều lựa chọn** · Cà phê · `CA-08` · Chưa xác minh
- **Thay sữa / nguyên liệu** · Cà phê · `CA-09` · Chưa xác minh
- **Ghi chú từng ly** · Cà phê · `CA-10` · Chưa xác minh

**Cụm gốc 22 · Mức 2 · Cảnh báo dị ứng và hết món**

- **Quy tắc dị ứng** · Cà phê · `CA-11` · Chưa xác minh
- **Tạm hết món / hết topping** · Cà phê · `CA-14` · Chưa xác minh

**Cụm gốc 23 · Mức 2 · Gửi món đến bar/bếp, định tuyến và theo dõi món**

- **Order chuyển đến bar** · Cà phê · `CA-15` · Chưa thấy đường thao tác
- **Hàng đợi bar** · Cà phê · `CA-16` · Chưa thấy đường thao tác
- **Gọi bổ sung sau khi báo bếp** · Nhà hàng · `NH-12` · Chưa xác minh
- **Trạm chế biến và định tuyến** · Nhà hàng · `NH-13` · Chưa thấy đường thao tác
- **Trạng thái từng món** · Nhà hàng · `NH-14` · Chưa thấy đường thao tác

**Cụm gốc 24 · Mức 2 · Hủy món đã gửi, trả món và làm lại**

- **Bỏ món đã gửi** · Cà phê · `CA-18` · Chưa xác minh
- **Trả món bếp / làm lại** · Nhà hàng · `NH-18` · Chưa xác minh
- **Món tặng, hủy, giảm sau gửi bếp** · Nhà hàng · `NH-19` · Chưa xác minh

**Cụm gốc 51 · Mức 3 · In lại phiếu bar**

- **In lại phiếu bar** · Cà phê · `CA-17` · Chưa xác minh

**Cụm gốc 72 · Mức 4 · Gọi món QR**

- **QR gọi món** · Cà phê · `CA-28` · Chưa xác minh

### N03 · Công thức, sơ chế, tiêu hao và phụ phí

**Cụm gốc 26 · Mức 2 · Công thức, quy cách và tiêu hao nguyên liệu**

- **Công thức nguyên liệu** · Cà phê · `CA-20` · Chưa thấy đường thao tác
- **Quy đổi quy cách nguyên liệu** · Cà phê · `CA-21` · Chưa xác minh
- **Công thức theo biến thể/topping** · Cà phê · `CA-22` · Chưa thấy đường thao tác
- **Hao hụt nguyên liệu** · Cà phê · `CA-24` · Chưa xác minh
- **Kiểm kê nguyên liệu cuối ngày** · Cà phê · `CA-25` · Chưa xác minh
- **Định lượng / công thức** · Hàng hóa · `HH-11` · Chưa xác minh
- **Tồn nguyên liệu, sơ chế, giá vốn** · Nhà hàng · `NH-28` · Chưa xác minh

**Cụm gốc 83 · Mức 4 · Phí bao bì, dịch vụ và phòng riêng**

- **Túi / hộp / cốc tính phí** · Cà phê · `CA-27` · Chưa xác minh
- **Phụ thu dịch vụ / phòng riêng** · Nhà hàng · `NH-22` · Chưa xác minh

**Cụm gốc 85 · Mức 4 · Sơ chế theo mẻ, thứ tự món**

- **Sơ chế theo mẻ** · Cà phê · `CA-23` · Chưa xác minh
- **Thứ tự khai vị/món chính/tráng miệng** · Nhà hàng · `NH-15` · Chưa xác minh

### K01 · Quỹ phòng theo đêm, giá phòng và đặt chỗ

**Cụm gốc 27 · Mức 2 · Phòng, lịch phòng và tồn có thể bán**

- **Danh mục loại phòng và phòng** · Khách sạn · `KS-01` · Chưa thấy đường thao tác
- **Lịch phòng theo ngày và loại** · Khách sạn · `KS-02` · Chưa thấy đường thao tác
- **Quản lý quỹ phòng** · Khách sạn · `KS-03` · Chưa xác minh
- **Ngăn bán đúp khi đồng thời** · Khách sạn · `KS-14` · Chưa xác minh

**Cụm gốc 28 · Mức 2 · Giá phòng cơ bản**

- **Giá theo giờ / qua đêm / theo ngày** · Khách sạn · `KS-04` · Chưa xác minh

**Cụm gốc 29 · Mức 2 · Giữ, sửa và hủy đặt phòng; khách không đến**

- **Nhận đặt trực tiếp** · Khách sạn · `KS-07` · Chưa thấy đường thao tác
- **Xác nhận giữ chỗ / hết hạn giữ** · Khách sạn · `KS-08` · Chưa xác minh
- **Sửa đặt phòng** · Khách sạn · `KS-10` · Chưa xác minh
- **Hủy / no-show** · Khách sạn · `KS-11` · Chưa xác minh

### K02 · Lễ tân, buồng phòng và khóa kỹ thuật

**Cụm gốc 30 · Mức 2 · Lễ tân, thông tin khách và dữ liệu thông báo lưu trú**

- **Check-in khách vãng lai / có đặt** · Khách sạn · `KS-15` · Chưa thấy đường thao tác
- **Thêm khách đi cùng / thông tin lưu trú** · Khách sạn · `KS-17` · Chưa xác minh
- **Lấy dữ liệu phục vụ thông báo lưu trú** · Khách sạn · `KS-18` · Chưa xác minh
- **Đổi phòng trong kỳ ở** · Khách sạn · `KS-19` · Chưa xác minh
- **Gia hạn / rút ngắn** · Khách sạn · `KS-20` · Chưa xác minh
- **Phòng đến/đi/đang ở** · Khách sạn · `KS-33` · Chưa xác minh

**Cụm gốc 31 · Mức 2 · Tình trạng buồng và phòng khóa kỹ thuật**

- **Buồng sạch / bẩn / đã kiểm** · Khách sạn · `KS-21` · Chưa thấy đường thao tác
- **Phòng hỏng / khóa kỹ thuật** · Khách sạn · `KS-23` · Chưa xác minh

**Cụm gốc 54 · Mức 3 · Trả/nhận sớm muộn và phân công buồng**

- **Nhận sớm / trả muộn** · Khách sạn · `KS-16` · Chưa xác minh
- **Phân công dọn buồng** · Khách sạn · `KS-22` · Chưa xác minh

**Cụm gốc 94 · Mức 5 · Tài sản thất lạc và bảo trì khách sạn**

- **Tài sản thất lạc / bảo trì** · Khách sạn · `KS-35` · Chưa xác minh

### K03 · Sổ phòng, dịch vụ, chốt đêm và chỉ số

**Cụm gốc 32 · Mức 2 · Phát sinh phòng, sổ phòng và tất toán**

- **Minibar / giặt ủi / ăn uống ghi vào phòng** · Khách sạn · `KS-24` · Chưa xác minh
- **Sổ chi tiết thanh toán phòng** · Khách sạn · `KS-25` · Chưa thấy đường thao tác
- **Trả phòng và tất toán** · Khách sạn · `KS-28` · Chưa thấy đường thao tác

**Cụm gốc 33 · Mức 2 · Chốt ngày và đối soát doanh thu khách sạn**

- **Chốt ngày khách sạn** · Khách sạn · `KS-30` · Chưa thấy đường thao tác
- **Đối soát doanh thu ngày nghiệp vụ** · Khách sạn · `KS-31` · Chưa xác minh

**Cụm gốc 78 · Mức 4 · Ủy quyền thẻ, tách sổ phòng và công nợ khách sạn**

- **Tách sổ khách và công ty** · Khách sạn · `KS-26` · Chưa xác minh
- **Tạm ứng / ủy quyền thẻ** · Khách sạn · `KS-27` · Chưa xác minh
- **Trả phòng còn công nợ** · Khách sạn · `KS-29` · Chưa xác minh

**Cụm gốc 93 · Mức 5 · Công suất phòng, ADR và RevPAR**

- **Công suất / ADR / RevPAR** · Khách sạn · `KS-32` · Chưa xác minh

### K04 · OTA, đặt đoàn và gói lưu trú

**Cụm gốc 76 · Mức 4 · Đặt OTA và đồng bộ kênh phòng**

- **Đặt từ OTA / điều phối kênh** · Khách sạn · `KS-13` · Chưa xác minh

**Cụm gốc 77 · Mức 4 · Quản lý đặt đoàn và gói giá lưu trú**

- **Gói giá và điều kiện** · Khách sạn · `KS-06` · Chưa xác minh
- **Đặt đoàn / allotment** · Khách sạn · `KS-12` · Chưa xác minh

### D01 · Báo giá, hợp đồng, đơn sỉ và cổng đặt

**Cụm gốc 38 · Mức 2 · Báo giá và trạng thái đơn bán sỉ**

- **Báo giá có hạn** · Đại lý · `DL-06` · Chưa xác minh
- **Đơn bán sỉ có trạng thái riêng** · Đại lý · `DL-08` · Chưa xác minh

**Cụm gốc 87 · Mức 4 · Hợp đồng khung, gọi hàng và giao thẳng từ nhà cung cấp**

- **Hợp đồng / đơn khung và gọi hàng** · Đại lý · `DL-07` · Chưa xác minh
- **Giao thẳng từ nhà cung cấp** · Đại lý · `DL-17` · Chưa xác minh

**Cụm gốc 97 · Mức 5 · Tuyến bán, cổng đại lý và nhập đơn hàng loạt**

- **Tuyến bán hàng và người phụ trách** · Đại lý · `DL-27` · Chưa xác minh
- **Cổng đặt sỉ / nhập đơn hàng loạt** · Đại lý · `DL-28` · Chưa xác minh

### D02 · Thưởng, hoa hồng và hiệu quả đại lý

**Cụm gốc 96 · Mức 5 · Thưởng doanh số, hoa hồng và hiệu quả đại lý**

- **Chiết khấu cuối kỳ / thưởng doanh số** · Đại lý · `DL-11` · Chưa xác minh
- **Hoa hồng đại lý / nhân viên** · Đại lý · `DL-29` · Chưa xác minh
- **Báo cáo đại lý/kênh/nhóm giá** · Đại lý · `DL-30` · Chưa xác minh
