# Slink · Tiến độ và điều kiện bàn giao

**Cập nhật ngày 28/12/2026.** [PR #128](https://github.com/huynhbao2024bm-a11y/Slink/pull/128) đã gộp vào `main` tại `6d4e8cf`. Cơ sở dữ liệu đã cập nhật. Đang chuẩn bị triển khai cùng giao diện mới. Bản web đã xác minh trước đợt này là `206465d`. Còn cần nghiệm thu với cửa hàng thử riêng.

## Ưu tiên tiếp theo

| Việc | Phạm vi và điều kiện | Bằng chứng cần có |
| --- | --- | --- |
| 1. Giữ đúng tiền và hàng | Đã đối chiếu hai phiên đăng nhập độc lập trên máy. Đã thử hai thu ngân, hai kho và tranh chấp mặt hàng cuối. Tiếp theo thử nhiều ca, phân quyền khác kho và các bản ứng dụng khác phiên bản. | [Bài kiểm tra ngày 19/12](acceptance/MERCHANT_ACCEPTANCE_20261219.md) đạt 27/27 trên PGlite và PostgreSQL 18.6 tạm. Cần lặp lại trên bản triển khai thử, kiểm tra số liệu cũ và nhiều thiết bị. |
| 2. Kiểm tra thao tác từng ngành | Đã chạy xong 10 luồng quán ăn, lưu trú và bán sỉ từng bị kẹt. Dùng cửa hàng thử để kiểm tra chéo giữa hai tài khoản. | Cùng một chứng từ, số dư và tồn kho phải khớp sau khi đổi máy, mở lại trang hoặc đăng nhập lại. |
| 3. Xác nhận tích hợp | Cần cửa hàng thử tách biệt, GHN thử nghiệm và Gemini với ảnh đã che thông tin riêng. | Xác nhận gửi đơn, cập nhật phí, hoàn hàng, đối soát thu hộ và chất lượng nhận dạng ảnh. Phản hồi mô phỏng chỉ chứng minh cách Slink xử lý. |
| 4. Kiểm soát phát hành | Đã xác minh [sao lưu](https://github.com/huynhbao2024bm-a11y/Slink/actions/runs/52233593239), [áp dụng SQL và kiểm tra quyền](https://github.com/huynhbao2024bm-a11y/Slink/actions/runs/52233768678) đến `20261227170000`. | [Quy trình phát hành](DEPLOYMENT.md), kiểm tra sau triển khai, diễn tập khôi phục và quay lui, kiểm tra nâng cấp ứng dụng. |

## Các điều kiện còn mở

Đối chiếu [bảy điều kiện bàn giao](BUILD_CHARTER.md) trước mỗi lần mở rộng phạm vi sử dụng.

- **Nghiệp vụ và dữ liệu** — thử với cửa hàng riêng, đối chiếu sổ sau khi ngắt mạng, gửi lại, đăng nhập ở máy khác và khôi phục bản sao.
- **Quyền và riêng tư** — kiểm tra phân quyền trên bản triển khai, hồ sơ pháp lý và khả năng xử lý yêu cầu dữ liệu.
- **Nền tảng** — phân biệt kết quả trình duyệt giả lập kích thước với cài đặt và nâng cấp thật trên iOS, Android.
- **Tích hợp và vận hành** — kiểm tra từng dịch vụ được cung cấp, giới hạn, sự cố, theo dõi, hỗ trợ và khôi phục. Xem [điều kiện tích hợp](COMMERCIAL_READINESS.md).
- **Nghiệm thu cửa hàng** — chủ và nhân viên tự thiết lập, bán, nhập kho và chốt ngày trên dữ liệu đại diện.

## Nhật ký gần nhất

### 28/12 · Trang giới thiệu, thu chi và kho hàng

- **Mục tiêu** — Mở đăng ký hoặc đăng nhập trực tiếp. Cho người dùng tra giao dịch, đổi quỹ và xem tồn kho ngay trên điện thoại.
- **Phạm vi** — Hiển thị ảnh sản phẩm thật, giữ phần nội dung quản trị, giá, trợ giúp và chính sách. Gỡ hiệu ứng vẽ liên tục. Chỉ mở bộ lọc nâng cao khi cần và không gắn giao dịch của quỹ cũ vào quỹ mới. Giữ các tác vụ kho theo quyền.
- **Bằng chứng cục bộ** — Chrome 390 × 844, cùng dữ liệu trống, đầu danh sách giao dịch chuyển từ 1.017 px lên 561 px. Số lần gọi requestAnimationFrame khi đứng yên trên trang giới thiệu 1440 × 900 giảm từ 120 xuống 0 trong 2 giây. Đây là phép đo cục bộ. Đã thử menu bàn phím, lọc và bỏ lọc, phản hồi ngân hàng về sau, thu chi, kho và bán hàng ở 390 và 1440 px trong [kiểm thử trình duyệt](../e2e/commercial-responsive.js). Cũng đã kiểm tra 320 và 768 px trên Chrome.
- **Trước khi xác nhận phát hành** — Cần cả hai kiểm tra GitHub, đối chiếu bản trên web với mã đã gộp và xác nhận kênh cập nhật Android riêng. Không giao dịch với tiền hoặc tài khoản thật trong thử nghiệm.

### 28/12 · Hiệu lực cấu hình quản trị và APK 0.10.3

- **Mục tiêu** — Kiểm tra từ thao tác của quản trị tới kết quả cửa hàng nhận được. Tách các tùy chọn có tác dụng thực tế khỏi phần tích hợp chưa hỗ trợ.
- **Phạm vi quản trị** — Mỗi biểu mẫu dùng một luồng lưu. Hủy thay đổi VietQR không ghi ngân hàng. Giữ bản đang soạn ở mục khác khi lưu. Lọc cài đặt không dấu, tìm cửa hàng cho ngoại lệ và thông báo, sửa mã ưu đãi, hiển thị nội dung đã xuất bản trên trang chủ, hướng dẫn và Tổng quan. Thông báo ở đây chỉ gửi trong ứng dụng. Không cung cấp nút gửi email hàng loạt, đổi liên kết APK, phát hóa đơn điện tử hay đăng nhập thay cửa hàng.
- **Quyền và giới hạn** — Dừng cho mọi cửa hàng có ưu tiên cao nhất. Cấu hình riêng theo cửa hàng áp dụng trước quy tắc chung theo gói và tỷ lệ. Các quyền nhân viên, hạn mức AI và điều kiện gói vẫn được kiểm tra. Áp dụng cho lên đơn giọng nói, đọc phiếu nhập, đọc đơn online và xuất sổ TT152. Các mức thuế do quản trị nhập chỉ dùng tham khảo trong tệp xuất. Không tự thay đổi giá trị giao dịch. Cấu hình giới hạn số lần sai mật khẩu và thời gian chờ quản trị chỉ được siết trong giới hạn của máy chủ. Giới hạn ảnh sản phẩm áp dụng trước khi nén trên thiết bị.
- **Kiểm chứng cục bộ** — 206/206 kiểm tra máy chủ đạt khi bật kiểm tra quản trị trên Chrome. [Kịch bản trình duyệt](../e2e/subscription-pricing-browser.js) mở 22 mục ở 320, 390, 768 và 1440 px, lưu và đọc lại phiên bản của 13 biểu mẫu cài đặt, kiểm tra sửa gói, VietQR, hồ sơ cửa hàng, tìm kiếm, nội dung công khai, CSV và hai trang tính Excel. Dữ liệu riêng, payOS mô phỏng. Đây là kiểm tra bố cục mọi mục và kiểm tra nghiệp vụ có chọn lọc. Chưa nghiệm thu mọi nút với mọi quyền hoặc nhà cung cấp thật.
- **Dữ liệu** — Kiểm tra 90 bản SQL trên cơ sở dữ liệu thử. Sau khi gộp #128 đã áp dụng [hàm đọc chính sách](../server/migrations/20261227170000_store_feature_policy.sql) và kiểm tra quyền thành công. Giao diện mới không yêu cầu thêm SQL.
- **Phát hành Android** — Đã hủy lượt ký cũ 52091799250 vì nó dùng mã trước #128. Cần phát hành 0.10.3 (3048) từ mã đã gộp, duyệt môi trường ký độc lập và kiểm tra lại tệp tải về. Kênh công khai lúc chuẩn bị là 0.10.2 (3047).

### 27/12 · Phát hành web #127

- **Mục tiêu và phạm vi.** Đưa bản đã kiểm tra lên cả hai tên miền. Nội dung tệp của `206465d` trùng với bản được kiểm tra tại `6e0e24f`. [CI trên main](https://github.com/huynhbao2024bm-a11y/Slink/actions/runs/52089336168) đạt cả kiểm tra API, PostgreSQL và dựng ứng dụng.
- **Dữ liệu và triển khai.** [Bản sao lưu mã hóa](https://github.com/huynhbao2024bm-a11y/Slink/actions/runs/52089348366) đã được xác minh. [Quy trình cập nhật](https://github.com/huynhbao2024bm-a11y/Slink/actions/runs/52089916114) áp dụng 20261219140000, 20261227090000 và kiểm tra quyền thành công. GitHub chưa có RENDER_API_KEY nên đã triển khai từ main qua kết nối Render sau khi đối chiếu mã phiên bản.
- **Bằng chứng.** Render báo Live lúc 16 giờ 46 ngày 27/12 theo giờ Việt Nam. [Kiểm tra sau triển khai](https://github.com/huynhbao2024bm-a11y/Slink/actions/runs/52090247784) đạt. Hai tên miền trả ready và phục vụ cùng bản b19088a0d293c33ab006. HTML trang gói, JS và CSS công khai của ứng dụng, trang gói và quản trị khớp bản đã gộp sau chuẩn hóa xuống dòng. Chrome trên slink.com.vn hiển thị đúng giá tháng và năm so với API ở 320, 390 và 1.440 px. Mở quản trị khi chưa đăng nhập dẫn đến cổng đăng nhập, API cấu hình nội bộ trả 401.
- **Giới hạn.** Chưa thao tác quản trị sau đăng nhập trên production, chưa phát sinh thanh toán thật hay phát hành APK. Cần đối chiếu các giao dịch cũ với sao kê và kiểm tra tích hợp trên cửa hàng thử riêng.

### 27/12 · Đối chiếu tiền gói, bảng giá và quản trị

- **Mục tiêu và phạm vi.** Chủ cửa hàng xem đúng giá, người quản trị kiểm tra khoản thu và quản lý giá ở một nơi. Trên màn hình nhỏ, thu gọn điều hướng, quyền lợi và các trường ít dùng. Trang gói báo lỗi và cho tải lại khi thiếu bảng giá. Máy chủ kiểm tra lại giá khi tạo yêu cầu. Ứng dụng cũ chưa gửi giá đã xem nên chưa có bước so sánh đó.
- **Lỗi đã tái hiện.** Báo cáo tháng từng cộng cả đơn VietQR đã duyệt lẫn phiếu thu tương ứng. Ba khoản 990.000 đ, 1.779.000 đ và 1.423.200 đ cho ra 5.615.400 đ. Bản mới tính đúng 4.192.200 đ từ phiếu thu. Hoàn 123.200 đ còn 4.069.000 đ trước chi phí. VietQR mới gia hạn theo tháng lịch. Giữ nguyên hạn đã cấp trước đó.
- **Bằng chứng trên máy.** [Kiểm tra giao dịch](../server/test/pricing-tiers-checkout.test.js) chạy với PGlite và PostgreSQL 18.6 tạm dưới quyền ứng dụng. [Kiểm tra Chrome](../e2e/subscription-pricing-browser.js) tạo cửa hàng thử riêng, mất phản hồi rồi thử lại vẫn một đơn. Một lần duyệt ghi 1.423.200 đ khớp phiếu thu, tổng quan và báo cáo tháng. Đổi giá thử từ 99.000 đ sang 123.456 đ khớp sau tải lại và đơn mới, yêu cầu giá cũ bị từ chối 409. Tài khoản cửa hàng đọc cấu hình nội bộ bị từ chối 403. Mở 22 mục quản trị ở 320, 390, 768 và 1.440 px, kiểm tra tràn ngang. Bộ máy chủ đạt 206/206 trước đợt tinh chỉnh bố cục. Sau khi chỉnh, 9/9 bài liên quan đạt, gồm đăng nhập quản trị, xác thực hai bước và đăng xuất qua menu điện thoại. Kiểm tra trước phát hành trên máy đạt.
- **Điều kiện phát hành.** Sao lưu, chạy migration [20261227090000](../server/migrations/20261227090000_platform_subscription_reporting.sql), xác minh quyền và cấu trúc rồi triển khai. Đối chiếu số liệu cũ với phiếu thu, khoản hoàn và sao kê. Cần thử riêng webhook, chuyển tiền và email thực. Dữ liệu kiểm thử tách biệt, chưa thay đổi giá hoặc giao dịch đang vận hành.

### 26/12 · Chốt ca khi nhiều người cùng thao tác

- **Lỗi đã tái hiện.** Khi số dự kiến là 100.000 đ và thực đếm là 99.000 đ, máy khác thu thêm 15.000 đ. Máy chủ từng cho phép chốt với lý do cũ và ghi thiếu 16.000 đ. Bản mới gửi kèm số dự kiến đã xem, so sánh lại sau khi khóa ca và từ chối nếu đã thay đổi. Màn hình giữ số đếm và lý do để người dùng kiểm tra lại. Nếu máy khác đã chốt, không cho gửi tiếp trên ca đó.
- **Bằng chứng.** [Kiểm thử API](../server/test/api.test.js) đạt 30/30 trên PGlite. Chạy riêng bài hai thu ngân với nhóm kết nối PostgreSQL 18.6 tạm, quyền thử nghiệm. Hai yêu cầu nhận cùng phiếu chỉ cộng hàng một lần, hai thu ngân cùng bán đơn vị cuối chỉ tạo một đơn, số dư hai kho lần lượt 0 và 1. Hai yêu cầu cùng chốt ca chỉ một lần thành công. [Hai phiên Chrome](../e2e/store-sync-browser.js) kiểm tra giữ bản nhập, xác nhận lại 115.000 đ và chênh lệch cuối bằng 0. Kiểm tra trước phát hành đạt.
- **Giới hạn.** Chưa phát hành. Máy chủ vẫn nhận định dạng cũ để giữ khả năng gửi lại. Bản cũ không gửi số dự kiến khi có mạng sẽ chưa được bảo vệ bằng kiểm tra mới. Cần triển khai máy chủ trước rồi cập nhật web và ứng dụng. Chưa đo tải thực tế.

### 26/12 · Đồng bộ thu chi và kho giữa hai phiên đăng nhập

**Mục đích.** Người giữ kho và người xem sổ quỹ nhìn thấy thay đổi khi vẫn đang ở màn hình hiện tại. Tập trung vào Thu chi, Tồn kho và Nhập hàng. Không đổi cấu trúc cơ sở dữ liệu.

- Khi màn hình đang mở và có mạng, ứng dụng hỏi máy chủ mỗi 10 giây. [Máy chủ](../server/store-sync.js) xác nhận phiên, quyền thành viên và trả một mã so sánh dựa trên phạm vi truy cập cùng 32 sự kiện gần nhất. Khi mã thay đổi, máy nhận đọc lại dữ liệu từ API theo quyền của mình. Mất mạng, đang gửi thao tác hoặc có dữ liệu chờ gửi thì hoãn kiểm tra.
- Mã so sánh là tín hiệu để tải lại. Giao dịch ghi muộn ngoài 32 sự kiện hoặc thao tác thiếu nhật ký có thể chưa được phát hiện ngay. Sau 3 phút, lượt kiểm tra thành công tiếp theo tải lại dù mã không đổi. Cần đo tải trên PostgreSQL khi nhiều máy cùng mở và thử các trường hợp ghi đồng thời trước phát hành.
- [Bài thử hai phiên](../e2e/store-sync-browser.js) dùng Chrome, hai kho lưu trình duyệt tách biệt của cùng chủ cửa hàng và PGlite tạm. Một phiên ghi qua API, phiên kia xem giao diện di động. Kiểm tra mất mạng, chặn kiểm kê theo số liệu cũ, giữ ghi chú phiếu chi và gửi lại phiếu nhập, khoản trả nhà cung cấp cùng mã. Không sử dụng dữ liệu thật.
- Kết quả trên máy đạt 204/204 kiểm thử máy chủ, 27/27 tình huống đối soát và kiểm tra trước phát hành. Hai phiên cùng thấy kết quả nhập hai ram 10 tờ và bán 2 tờ. Đối chiếu cuối trên API còn 18 tờ trị giá 18.000 đ, thu 11.000 đ, chi 13.000 đ, còn phải trả 10.000 đ. Khi mã không đổi, bài thử không ghi nhận yêu cầu tải lại danh sách tồn.

### 26/12 · Bán sỉ và kiểm tra theo ngành

- **Bán sỉ.** Sửa bảng tạo báo giá tự đóng khi tìm khách và số dư trên thẻ khách chậm cập nhật sau khi giao hàng. [Bài thử](../e2e/wholesale-browser.js) giữ phản hồi công nợ trong lúc gõ, kiểm tra mã báo giá, nội dung tìm hàng và vị trí nhập. Giữ 5 trong 8 sản phẩm, giao 3 rồi 2, thu 20.000 đ. Số dư trên thẻ khớp với sổ lần lượt 36.000 đ, 60.000 đ, 40.000 đ. Tồn cuối 3, hết hàng giữ chỗ.
- **Quán ăn.** Kiểm tra năm luồng mở bàn và trả tiền, gộp bàn và tách hóa đơn, tùy chọn món, định lượng, hao hụt. Dùng mô hình nhà hàng cho thao tác theo bàn, quán cà phê cho thử hao hụt. Một đơn thu 40.000 đ tiền mặt và 20.000 đ chuyển khoản, tồn từ 5 xuống 3.
- **Lưu trú.** Kiểm tra đặt và trả phòng, chặn trùng lịch, đổi phòng, phân công dọn phòng và chốt ngày. Đã kiểm tra đặt phòng còn sau khi tải lại.
- **Phạm vi.** Cả 21 bài trình duyệt chạy đạt trên máy qua các lượt kiểm tra, gồm 10 bài từng bị kẹt và 11 bài kiểm tra khác. Đối soát lại 27/27 tình huống trên PGlite. Dùng dữ liệu tạm và phản hồi giả lập cho dịch vụ ngoài. Chưa thử GHN và Gemini thật, chưa nghiệm thu trên thiết bị cài ứng dụng.
- **Đóng gói.** Kiểm tra trước phát hành đạt. Tài nguyên Android sau sửa bán sỉ là `d47b84c9e2fd52d3fbd1`. Chưa ký hay phát hành APK.

### 26/12 · Dọn mã nguồn và tài liệu

Tại `85c8768`, chuyển 19 tệp chức năng vào [client](../client/), dùng [danh sách tài nguyên chung](../server/public-assets.js) cho web, Android và bản xem trước. Đối chiếu trước và sau khi di chuyển cho thấy 73 đường dẫn giữ nguyên nội dung, hai gói JS và CSS khớp, mã tài nguyên Android vẫn là `24e9358dab1d607d8783`. Kiểm tra trước phát hành tại máy và 204/204 bài máy chủ đạt sau khi dọn, trước đợt sửa giao diện bán sỉ. Lịch sử cũ được giữ ở [thư mục lịch sử](history/).

### 19/12 · Sửa tám lỗi trên nhánh phát triển

GHN giữ môi trường, kiểm tra thông tin lấy hàng, nơi nhận, tiền còn phải thu và thứ tự cập nhật phí. SIK giới hạn duyệt theo lựa chọn và bảo vệ thay đổi giá mới hơn. Phiếu nhập dùng giá vốn bình quân và phân biệt nhập mua với tăng số lượng. [Kết quả và giới hạn](acceptance/MERCHANT_ACCEPTANCE_20261219.md).

## Hồ sơ cũ

- [Tháng 12 đến ngày 19](history/2026-12.md) gồm triển khai #125, cơ sở dữ liệu, GHN và SIK.
- [Tháng 11](history/2026-11.md) gồm quản trị, phát hành Android, kho và đối soát.
- [Mốc ban đầu và nhật ký quyết định](history/baseline.md) giữ nguyên các mốc và ưu tiên ở thời điểm lập kế hoạch.
