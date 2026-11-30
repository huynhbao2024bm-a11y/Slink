# Đánh giá sẵn sàng production và kế hoạch phát hành Slink

Cập nhật ngày **30/11/2026**, giờ Việt Nam. Phạm vi gồm web/PWA, APK Android, máy chủ, cơ sở dữ liệu, ứng dụng Windows, thu phí Slink và quản trị nền tảng. Bản này tổng hợp trạng thái tại thời điểm kiểm tra. Nhật ký theo phiên nằm trong [Delivery roadmap](DELIVERY_ROADMAP.md).

## 1. Quyết định phát hành

**Slink đã vượt mức demo. Chưa đủ điều kiện mở bán công khai hay cam kết vận hành cho cửa hàng.** Hệ thống đang chạy trên máy chủ thật, có nghiệp vụ được ghi bền, dùng quyền theo cửa hàng và đã chạy trên PostgreSQL thật với dữ liệu thử. Mức phù hợp hiện tại là **demo có kiểm soát và chuẩn bị pilot bằng dữ liệu thử**. Sau khi khóa được phát hành, khôi phục dữ liệu, bảo mật và vận hành, mới mở **pilot tối thiểu với một cửa hàng đồng ý tham gia**. Bắt đầu thu phí sau khi có chủ thể giao kết, chính sách đã duyệt và quy trình tài chính, hỗ trợ hoạt động.

Ưu tiên sản phẩm vẫn là **thu chi, công nợ và kho**. POS đủ để nhân viên tạo chứng từ và đưa đúng số vào kho và quỹ. Trong bản đầu, tiền mặt hoặc chuyển khoản xác nhận thủ công là phạm vi có thể nghiệm thu. Kết nối ngân hàng, hóa đơn điện tử, vận chuyển, sàn, CRM mở rộng, AI huấn luyện, tích hợp thiết bị và tự động hóa công nghiệp chỉ trở thành điều kiện phát hành khi là một phần cam kết của gói hoặc pháp luật áp dụng cho luồng cụ thể.

Không yêu cầu dùng thiết bị vật lý trong đợt này. Xác minh web bằng Playwright và Android bằng giả lập, ghi đúng phiên bản được thử. Nếu iOS được công bố hỗ trợ, cần bằng chứng riêng bằng WebKit và môi trường mô phỏng iOS phù hợp cho Safari, thêm ra màn hình chính, lưu trữ và đồng bộ. Cho tới lúc đó, ghi rõ mức hỗ trợ iOS khi bán và bàn giao.

## 2. Mốc đã xác minh ngày 30/11/2026

| Hạng mục | Bằng chứng | Giới hạn kết luận |
| --- | --- | --- |
| Mã công khai và web | GitHub `main` và Render đang chạy `64fc74b`, deploy `dep-dc5cpslbedkc73ej3ukg`. Render Auto-Deploy **Off**, health check `/api/ready`; HTTP 200 trả `ready`. `/api/health` cũng trả 200. | Readiness chỉ xác nhận điều kiện máy chủ trong lúc gọi. API quản trị mới chưa có trên web đã triển khai. |
| GitHub | `main` yêu cầu nhánh cập nhật và hai kiểm tra **API and schema acceptance** và **Production container build**. Cả hai đã đạt ở [PR #100](https://github.com/huynhbao2024bm-a11y/Slink/pull/100). | Chưa có lượt CI từ xa cho bản quản trị và workflow phát hành mới. |
| Android | [GitHub Release Android 0.10.0](https://github.com/huynhbao2024bm-a11y/Slink/releases/tag/android-v0.10.0), versionCode 3045, có APK và manifest, đích `64fc74b`. | Chưa có APK phát hành mang mã quản trị mới. Cần kiểm tra nâng cấp từ APK hiện hành trên giả lập. |
| Microsoft Store | Ảnh người dùng cung cấp trước đó ở bước **In certification**. | Chưa có bằng chứng mới từ Partner Center hoặc xác minh trang tải trên Store. |
| Giám sát | [Workflow uptime 46379801916](https://github.com/huynhbao2024bm-a11y/Slink/actions/runs/46379801916) thành công. Mã workflow có cơ chế tạo/cập nhật issue khi lỗi và webhook tùy cấu hình. | Chưa chứng minh cảnh báo tới đúng người và được xử lý khi xảy ra sự cố. Ping 5 phút do người dùng ghi nhận, không dùng làm cam kết uptime. |
| Sao lưu production | [Run backup 46332815156](https://github.com/huynhbao2024bm-a11y/Slink/actions/runs/46332815156) thành công ngày 30/11, artifact mã hóa `slink-encrypted-backup-16` còn hạn tới 30/12/2026. | Chưa nạp archive này vào cơ sở dữ liệu độc lập và đo thời gian phục hồi. |
| Nhánh cục bộ | `codex/production-release-gate-20261129` chứa workflow phát hành `e2bf721`, sửa diễn tập `9a52a27`, quản trị `25708d7`. PostgreSQL 18 local khôi phục và đối chiếu **69 bảng dữ liệu thử**. Bộ máy chủ **134/134** và E2E web **390×844, 1440×900** đạt trong đợt triển khai. | Các kết quả local không chứng minh cấu hình Render/Supabase thực tế, OTP thật hay phát hành chính xác commit mới. |
| Supabase | Dự án `ACTIVE_HEALTHY`, vùng `ap-northeast-1`; Render ở Singapore. Security Advisor báo 3 hàm có `search_path` thay đổi theo vai trò. Performance Advisor báo 81 mục thiếu index cho khóa ngoại và 31 index chưa dùng, đều mức INFO. | Đánh giá index dựa trên truy vấn và tải đo được. Không tạo/xóa hàng loạt chỉ theo thông báo. Vùng khác nhau cần đo độ trễ thật theo luồng. |
| Pháp lý | Dự thảo Điều khoản/DPA/Privacy tại commit local `ca35c7d` trên nhánh `codex/legal-pwa-20261129`. Người dùng cho biết chưa có thông tin chủ thể kinh doanh. | Bản công khai vẫn lấy nội dung cũ. Dự thảo chưa được phê duyệt hoặc tích hợp vào phiên bản phát hành. |

## 3. Đánh giá theo nghiệp vụ

| Nhóm | Đã có và đã thử ở mức nào | Điều còn thiếu trước khi cam kết |
| --- | --- | --- |
| Mở cửa hàng và nhận nhân viên | Đăng ký, xác minh, đăng nhập, quên/đổi mật khẩu, đăng nhập Google, thành viên theo vai trò, chọn cửa hàng và nhập CSV. Có kiểm thử API, browser và một số lần người dùng thử trên bản công khai trong lịch sử. | Thử tài khoản mới → xác minh → mời từng vai trò → đặt lại mật khẩu trên đúng bản staging. Đo mất thư, hết hạn, gửi lại, thu hồi lời mời, đăng xuất nhiều máy, thu hồi phiên và kịch bản khóa mất quyền của chủ. Hướng dẫn nhập dữ liệu thật và kiểm tra số dư mở sổ. |
| Sản phẩm và vốn | Có SKU, barcode, ảnh, biến thể, lịch sử giá, nhập CSV, sản phẩm theo lô và đơn vị nhập quy đổi. Quy đổi và ghi giá vốn đã có kiểm thử. | Nghiệm thu tính vốn theo chính sách đã chốt ở các biên giá 0, chiết khấu/phụ phí, trả NCC, chỉnh tồn, lô quy đổi và bán cùng lúc. Kiểm tra giá trị tồn đối chiếu sổ và ghi rõ đâu là giá trị ước tính. Dữ liệu cũ có vốn sai cần báo cáo đối chiếu và quy trình điều chỉnh có lịch sử, tránh sửa lịch sử hàng loạt. |
| Kho và mua hàng | Nhập, chuyển kho, kiểm kê, trả nhà cung cấp, công nợ NCC, theo dõi lô/hạn dùng và FEFO có mã. Luồng nhập, trả, kiểm kê và đồng thời có kiểm thử; mức phủ giữa các nhánh nghiệp vụ khác nhau. | Chạy một ngày kho đầy đủ trên staging. Thử nhiều kho và quyền thủ kho, nhập/nhận từng phần, đảo nghiệp vụ, chuyển kho lúc đang bán, hàng hết hạn, hoàn theo đúng lô, chi phí quy đổi, mất phản hồi sau lưu. Đối chiếu tồn đầu + biến động = tồn cuối theo mặt hàng, kho và lô. |
| Thu chi, công nợ và báo cáo | Có ca, thu/chi, tiền mặt/ngân hàng, trả từng phần, công nợ đến chứng từ, sổ và xuất dữ liệu. PostgreSQL local đã thử thu/trả, phân bổ, chốt ca, gửi lại và rollback một số lỗi. | Rà dư nợ khách/NCC đầu kỳ, thu thiếu/thừa, đổi hàng, tiền cọc nếu hứa hỗ trợ, đảo phiếu, và ranh giới giữa tiền mặt, chuyển khoản và công nợ. Đối chiếu ca, sổ quỹ, giao dịch ngân hàng, báo cáo kỳ và CSV cùng dữ liệu. Chốt định nghĩa doanh thu, giá vốn, lãi gộp và thời điểm ghi nhận với người phụ trách kế toán. |
| POS, trả hàng và thanh toán | Bán tại quầy, giỏ hàng, ghi phương thức, thanh toán tách, giảm giá, voucher, trả/hoàn, in và chia sẻ chứng từ. Có bằng chứng native DB cho bán/hoàn, tranh chấp tồn và chống ghi trùng. | Chạy end-to-end với thu ngân và chủ, trả một phần/toàn phần, lịch sử đơn và mã in. Ưu tiên thanh toán thủ công xác nhận và sổ khớp. Máy in và máy đọc mã là phụ kiện, điện thoại phải hoàn tất giao dịch cơ bản. Chứng từ bán hàng/PDF cần phân biệt rõ với hóa đơn điện tử hợp lệ. |
| Mất mạng và nhiều thiết bị | Có dữ liệu cục bộ, hàng đợi thao tác hỗ trợ, mã chống gửi trùng và xử lý xung đột. Một số giao dịch vẫn cần server. | Một bài thử hai máy cùng cửa hàng, cắt mạng tại các mốc trước gửi, đang gửi và sau server lưu, đóng/mở app, thoát tài khoản, chuyển cửa hàng, thu hồi quyền, nâng cấp APK có thao tác đang chờ. Chứng minh không mất chứng từ, không nhân đôi, không lấy nhầm dữ liệu. Kiểm tra rõ trường hợp lưu trữ trình duyệt hết chỗ hoặc bị dọn. |
| AI | Luồng đọc ảnh phiếu nhập và lên bản nháp, có quyền, đối chiếu danh mục và bước người dùng chốt. Bản quản trị local thêm model, prompt, quota và lượt/token. | Thử Gemini thật với bộ ảnh đã che thông tin, chữ tay, mờ, giá thiếu, phụ phí, nhà cung cấp mới, mất mạng và giới hạn nhà cung cấp. Chốt độ chính xác, thời gian, chi phí, điều khoản xử lý dữ liệu. Duyệt quota theo luồng thất bại và chính sách trả lượt. Kiểm tra chỉ khóa AI khi hết hạn. |
| Gói Slink và quản trị | Nhánh local có Super/Ops, OTP email, ghi nhận tiền gói thủ công, giá, dùng thử, hạn mức AI, thu hồi, nhật ký, thông báo, bảo trì, báo cáo và phần giới thiệu. | Thiếu kích hoạt Super Admin/email OTP thật, quản lý thêm Super Admin, hồi phục quyền khi mất email, gia hạn/hủy/hoàn và đối soát tiền gói đầy đủ, hạ cấp ngoài AI, demo riêng có reset, xử lý yêu cầu xóa, xử lý dữ liệu huấn luyện, ghi nguồn giới thiệu lúc đăng ký và xử lý gian lận nâng cao. payOS tiền bán và payOS tiền gói có vòng đời và sổ riêng. |
| Nền tảng và tốc độ | Web, PWA và APK phát hành có luồng chính. Đo giảm tải font/cache trên trình duyệt thử có kết quả. | Đo thời gian mở, danh mục lớn, thanh toán, kho và thu chi trên mạng chậm, tải đồng thời, tình trạng hết bộ nhớ đệm. So sánh p50/p95 và tỷ lệ lỗi bằng tải mục tiêu. Thử bàn phím, chế độ chữ lớn, khả năng đọc bằng trình đọc màn hình, vuốt/cuộn và biểu mẫu dài. |
| Tích hợp | Có adapter/cài đặt cho QR, Bank Webhook, MoMo/VNPAY, MISA/Viettel, vận chuyển và kênh bán. Thiết bị in có đường trình duyệt/PDF và tích hợp Android theo loại. | Có adapter không chứng minh nhà cung cấp thật hoạt động. Với mỗi tích hợp định mở, cần tài khoản/sandbox, phân quyền, xác thực webhook, gửi trùng đến muộn, tra cứu trạng thái, hủy/hoàn, đối chiếu và hỗ trợ khi nhà cung cấp ngừng. Tắt mục chưa đủ điều kiện ở bản đầu. |

## 4. Kế hoạch theo thứ tự thực hiện

### Mốc 0 · Cố định bản thử và bảo vệ dữ liệu

**Mục đích:** mọi người đang thử đúng mã, có đường trở lại khi lỗi.

- Tách môi trường staging dùng database, tài khoản, tên miền/API base, file lưu trữ và bí mật riêng. Tạo một cửa hàng dữ liệu thử có hai kho và các vai trò. Giữ bản cũ và máy chủ đang chạy ổn làm mốc đối chiếu.
- Mở PR đã rà soát từ `main` cho quy trình phát hành, phần kiểm tra khôi phục và trang quản trị. Tách phạm vi khi cần để workflow lên trước mã có migration. Chạy hai kiểm tra bắt buộc trên đúng head; giữ auto-deploy tắt. `production` hiện có secret migration và sao lưu, chưa có `RENDER_API_KEY` cho cách deploy hiện tại. Thiết lập quyền phát hành, người có quyền bấm deploy tay và cách ghi bằng chứng.
- Diễn tập từ **archive Supabase thật** trong nơi cô lập, dùng đúng khóa, kiểm tra phạm vi file đính kèm và vai trò. Chặn gửi email/webhook và chặn các tiến trình ngoài trong môi trường phục hồi. Ghi thời điểm snapshot, bảng/sequence, tổng kho/quỹ/công nợ, thời gian nạp và thời gian đưa API lên. Chốt số giao dịch tối đa chấp nhận mất (RPO) và thời gian phục hồi (RTO). Đánh giá lưu bản mã hóa độc lập, theo dõi tuổi backup, thời hạn lưu, khóa và phương án mất quyền GitHub. Chọn PITR hoặc lịch dày hơn nếu mức mất dữ liệu không chấp nhận được.
- Nghiệm thu quy trình phát hành **kiểm thử → sao lưu xác minh → chạy migration → kiểm tra quyền/schema → deploy đúng SHA → xác nhận readiness + thử nghiệp vụ**. Thử cập nhật từ schema đang chạy, mã cũ còn hoạt động khi migration cộng thêm cột, dừng giữa chừng và quay về bản ứng dụng đã biết tốt. Không tự dùng việc quay lại mã để suy ra dữ liệu đã quay lại.

**Đạt khi:** staging tái tạo được, backup production đã khôi phục và đối soát, có hồ sơ một lần release và quay lại bản ứng dụng trên môi trường thử. Mỗi lần phát hành có SHA, mã deploy, mã backup, migration và kết quả smoke test.

### Mốc 1 · Chốt một ngày vận hành chính xác

**Mục đích:** đủ để chủ và nhân viên quản lý tiền, hàng, công nợ trong ngày sử dụng thật.

- Nghiệm thu hai luồng trọng tâm. **Kho:** mở tồn → nhận hàng quy đổi → chuyển kho/kiểm kê → bán theo lô → hoàn/đảo → đối chiếu vốn. **Tiền:** mở ca → bán tiền mặt/chuyển khoản/ghi nợ → thu nợ một phần → nhập ghi nợ NCC → trả NCC → hoàn/chi → chốt ca và so báo cáo.
- Dựng các trường hợp gây lỗi đã gặp. Dùng 2 trình duyệt/phiên và giả lập Android để thử đồng bộ, dữ liệu quá hạn, gửi lại, cập nhật app, quyền bị thu hồi và nhiều người bán cùng một mặt hàng. Nghiệm thu tất cả thao tác nằm trong phạm vi offline đã công bố.
- Thực hiện trên staging có TLS, kết nối PostgreSQL phù hợp môi trường triển khai, APK thử đúng commit và các vai trò thật của sản phẩm. Kiểm tra số tiền/tồn trước và sau. Ghi tên kịch bản, bằng chứng và lỗi còn mở.

**Đạt khi:** không có lỗi làm sai tiền, sai tồn, lộ dữ liệu, mất hoặc trùng chứng từ. Mỗi vai trò đi hết đường chính và đường xử lý lỗi. Luồng nào không đạt thì sửa hoặc tắt trước pilot.

### Mốc 2 · Khép bảo mật, trợ giúp và vận hành

**Mục đích:** phát hiện và xử lý sự cố, quản lý được khi chủ phát triển không online.

- Xử lý hoặc có quyết định đánh giá rõ 3 cảnh báo Supabase `search_path`. Rà quyền runtime/migrator/backup, RLS sau migration mới, tenant và kho giới hạn, dữ liệu cục bộ khi đăng xuất, dùng chung thiết bị, API upload, rate limit, CSRF, session, CORS/TLS, log đã lọc, dependency và bí mật đã từng xuất hiện. Giới hạn quyền chỉnh secrets, deploy, restore và truy cập bản sao. Rà riêng giống production cho mọi API quản trị và vai trò Ops/Super.
- Cấp Super Admin cho tài khoản người dùng đã chốt và hoàn tất cấu hình gửi OTP thực tế. Thử gửi/nhận, hết hạn, thu hồi phiên, phục hồi truy cập và nhật ký hoạt động. Giữ thay đổi nguy hiểm có xác nhận, không thêm quyền xóa ngay vào giao diện trước khi có quy trình xóa đã duyệt.
- Bổ sung giám sát theo API và theo nghiệp vụ. Theo dõi lỗi 5xx, độ trễ, DB pool, tuổi backup, số hàng đợi lỗi, webhook/OTP và mức dùng AI. Cấu hình người nhận cảnh báo, kịch bản phục hồi hoặc nâng cấp, email hỗ trợ, kênh báo lỗi, giờ hỗ trợ và người thay thế. Thử một cảnh báo nổi bật từ đầu đến lúc nhận/xử lý.
- Chọn ngân sách cho hạ tầng ổn định. Render hiện chạy Free, tài liệu Render nêu giới hạn và khuyến cáo không dùng cho production. Chọn gói/dịch vụ đạt mục tiêu thời gian phục vụ. So độ trễ Render–Supabase theo số đo trước khi đổi vùng. Không dùng keep-alive thay cho cảnh báo, dung lượng và khả năng phục hồi.

**Đạt khi:** cảnh báo đến người trực, phân quyền và quyền khôi phục đã kiểm tra, admin đăng nhập được bằng OTP thật, cả đội biết cách xử lý lỗi ở ca bán.

### Mốc 3 · Chốt thương mại và dữ liệu cá nhân

**Mục đích:** có thể ký, thu phí, hỗ trợ khách đúng những gì công bố.

- Xác định chủ thể cung cấp dịch vụ, người có thẩm quyền đứng tên, thông tin pháp danh, thuế, ngân hàng, địa chỉ và hỗ trợ. Kiểm tra với người có chuyên môn khi điều kiện tuổi/đại diện, đăng ký kinh doanh, thuế, hợp đồng hay thanh toán ảnh hưởng trực tiếp. Chốt thủ tục áp dụng theo loại hình website/dịch vụ, tránh dùng logo thông báo khi chưa có căn cứ.
- Hoàn tất Điều khoản, Privacy, DPA, điều kiện cung cấp dịch vụ, thanh toán/gia hạn/hủy/hoàn. Phê duyệt nội dung trước khi công bố, đồng bộ web/PWA/APK và lưu phiên bản đã chấp thuận. Nội dung hiện có cần chỉnh các lời hứa về xuất toàn bộ dữ liệu, xóa trong 72 giờ và xử lý qua bên thứ ba theo năng lực thực tế.
- Lập danh mục dữ liệu và nhà xử lý (Render, Supabase, Firebase/Google, email, Gemini và nhà cung cấp đang bật), vùng, mục đích, thời hạn lưu, dữ liệu trên máy và trong backup. Thử hồ sơ xuất, chỉnh, xóa theo quyền, xác minh danh tính, xử lý chứng từ cần lưu, phản ứng sự cố, chuyển dữ liệu ra nước ngoài và yêu cầu của cơ quan có thẩm quyền. AI chỉ hỗ trợ đọc/chuẩn bị, người dùng xác nhận nghiệp vụ và không dùng kết quả thay cho chuyên môn thuế/kế toán.
- Tách **tiền của cửa hàng thu khách** và **tiền Slink thu cửa hàng**. Có thể thu thủ công sau khi đủ điều kiện pháp lý và đối soát. Thiết lập giá, thời gian thử và quyền sau hết hạn rõ ràng. Chốt quy tắc gia hạn/cancel/hoàn, hóa đơn cho phí Slink và biên nhận. Cổng payOS tự động chỉ bật khi nghiệm thu giao dịch thật/sandbox, chữ ký, phát lại, sai số tiền và đối soát. Nếu có luồng hóa đơn điện tử thuộc phạm vi áp dụng, lựa chọn nhà cung cấp và kiểm tra pháp lý, phát hành/điều chỉnh/thay thế theo quy định hiện hành; không dùng PDF bán hàng thay hóa đơn.
- Kiểm tra lời quảng bá ở landing và trang tải: chỉ ghi nền tảng, thiết bị, đồng bộ, tích hợp, tốc độ và SLA có bằng chứng. Xác minh Partner Center hiện ở bước nào và trang Store tải được nếu công bố kênh này.

**Đạt khi:** có chủ thể và người vận hành chịu trách nhiệm, tài liệu đã duyệt, thu phí/hoàn và hỗ trợ có bằng chứng, dữ liệu cá nhân có quy trình xử lý đã thử.

### Mốc 4 · Pilot giới hạn, sau đó mở bán

- Chọn một cửa hàng phù hợp, thống nhất mục tiêu, quy trình ghi nhận, phương án dự phòng và người hỗ trợ. Nhập dữ liệu thực theo phạm vi đã được duyệt. Chủ cửa hàng tự thực hiện onboarding, nhập hàng, thu chi, xem công nợ, bán/hoàn nếu cần, xuất sổ và chốt ngày.
- Theo dõi lỗi và độ trễ trong các ngày làm việc, kiểm tra cuối ca, kiểm kê đối chiếu và ghi yêu cầu còn thiếu. Mở rộng từng nhóm khi mục tiêu đã đạt liên tục; có công tắc tạm ngừng và cách quay về bản đã nghiệm thu.
- Sau pilot, ưu tiên tự động đối soát/gia hạn nếu có nhu cầu đủ lớn; hoàn chỉnh demo, giới thiệu, AI dataset có đồng ý, in nâng cao, vận chuyển/sàn. Tách mũi tự động hóa vật lý thành phạm vi riêng, với khảo sát thực địa, ngân sách, tích hợp thiết bị và tiêu chí an toàn/hoàn trả độc lập.

**Dừng mở bán ngay** nếu xuất hiện lỗi sai quỹ, sai tồn, rò dữ liệu cửa hàng, mất giao dịch sau đồng bộ, thiếu khả năng phục hồi, chưa có người xử lý sự cố hoặc chưa đủ điều kiện ký/thu phí. Phần còn thiếu chỉ làm tiếp sau khi sự cố đã có nguyên nhân và kiểm tra hồi quy.

## 5. Việc giao cho từng bên và cách ra quyết định

| Bên | Việc cần thực hiện hoặc chốt |
| --- | --- |
| Kỹ thuật Slink | Chuẩn bị staging, PR, bảng tương thích phiên bản, thử nâng cấp/rollback, đo RPO/RTO, so ledger, test phân quyền và đồng bộ, chạy giả lập, thêm giám sát, rà lời công bố. Chuẩn bị sẵn vị trí nhập secret, cấu hình provider và tài liệu vận hành. |
| Chủ dự án/người vận hành | Chốt cửa hàng pilot, người trực sự cố, ngân sách hạ tầng, thời gian gián đoạn/chứng từ mất tối đa chấp nhận được, quy tắc hoàn tiền và hỗ trợ. Cấp credential qua cơ chế riêng của nền tảng, giữ thông tin đăng nhập, phê duyệt deploy và tài liệu giao khách theo phạm vi. |
| Chủ thể kinh doanh/chuyên môn pháp lý, kế toán | Xác định bên đứng tên và năng lực giao kết, nghĩa vụ thuế/hóa đơn, điều khoản, quyền dữ liệu và cách giải quyết khiếu nại. Duyệt cách tính báo cáo theo phạm vi cung cấp. |
| Cửa hàng pilot | Thử thao tác hằng ngày, xác nhận số quỹ/tồn/công nợ cuối ngày, báo vướng mắc và xác nhận có thể tiếp tục vận hành với hướng dẫn sẵn có. |
| Nhà cung cấp tích hợp | Cấp quyền hoặc tài khoản sandbox/production cho các luồng thực sự mở. Có kênh liên hệ và cơ chế tra soát khi gián đoạn. |

Ngưỡng đề xuất để chốt trước pilot: chạy tối thiểu một ngày nghiệp vụ đầy đủ trên staging, sau đó đối chiếu theo từng ngày trong một tuần làm việc tại cửa hàng thử. Số tiền và số lượng đối chiếu phải khớp, mọi chứng từ phải truy vết được. Mục tiêu thời gian tải, độ trễ, RPO và RTO phải được thống nhất trước khi đo, theo mạng và tải dự kiến. Hồ sơ phát hành ghi rõ các mục chưa có bằng chứng, tính năng đang tắt và điều kiện cho phép bật.

## 6. Nguồn đối chiếu

- [Dịch vụ Render hiện tại](https://dashboard.render.com/web/srv-dbcafng473hc73fkk320), [giới hạn Render Free](https://render.com/docs/free) và [Sao lưu/PITR của Supabase](https://supabase.com/docs/guides/platform/backups).
- [Cảnh báo Supabase về search_path](https://supabase.com/docs/guides/database/database-linter?lint=0011_function_search_path_mutable) và [checklist Supabase khi đưa vào production](https://supabase.com/docs/guides/deployment/going-into-prod).
- [Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15](https://vanban.chinhphu.vn/?docid=214590&pageid=27160), [Nghị định 356/2025/NĐ-CP](https://vanban.chinhphu.vn/?docid=216387&pageid=27160), [Luật Thương mại điện tử 122/2025/QH15](https://vanban.chinhphu.vn/?docid=216503&pageid=27160) và [Nghị định 70/2025/NĐ-CP về hóa đơn, chứng từ](https://vanban.chinhphu.vn/?classid=1&docid=213179&pageid=27160&typegroupid=4). Đối chiếu cả văn bản sửa đổi/hướng dẫn hiện hành khi quyết định nghĩa vụ cụ thể.
- [Quy trình chứng nhận Microsoft Store cho PWA](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/pwa/app-certification-process).
