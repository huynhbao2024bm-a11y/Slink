(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SlinkLegalContent = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const LAST_UPDATED = '08/12/2026';
  const LAST_UPDATED_ISO = '2026-12-08';

  const TERMS_SECTIONS = [
    {
      title: 'Điều 1. Phạm vi áp dụng và Chấp nhận điều khoản',
      body: 'Điều khoản sử dụng này (“Điều khoản”) điều chỉnh toàn bộ việc đăng ký, truy cập và sử dụng phần mềm quản lý bán hàng đa mô hình Slink (bao gồm phiên bản Web, Progressive Web App và ứng dụng Android) cùng các dịch vụ liên quan do Slink cung cấp.',
      bullets: [
        'Bằng việc tạo tài khoản, bấm xác nhận đồng ý khi đăng ký hoặc tiếp tục sử dụng Slink, bạn xác nhận đã đọc, hiểu và đồng ý chịu ràng buộc bởi Điều khoản này cùng Chính sách bảo vệ dữ liệu cá nhân, Chính sách thanh toán và Cam kết dịch vụ.',
        'Nếu bạn đại diện cho hộ kinh doanh hoặc doanh nghiệp, bạn cam kết có đủ thẩm quyền xác lập thỏa thuận này cho đơn vị đó.',
      ],
    },
    {
      title: 'Điều 2. Định nghĩa thuật ngữ',
      body: 'Trong phạm vi Điều khoản này, các thuật ngữ dưới đây được hiểu thống nhất như sau:',
      bullets: [
        'Cửa hàng (Workspace): Không gian dữ liệu riêng biệt trên Slink gắn với một đơn vị kinh doanh cụ thể và một mô hình vận hành đã chọn.',
        'Tài khoản Chủ cửa hàng: Tài khoản khởi tạo cửa hàng, có toàn quyền quản trị nhân sự, gói dịch vụ, cấu hình thanh toán, khóa kỳ kế toán và xuất dữ liệu.',
        'Tài khoản Nhân viên / Tài khoản được mời: Tài khoản tham gia cửa hàng thông qua lời mời hợp lệ và chỉ hoạt động trong phạm vi vai trò được phân quyền (Quản lý, Phục vụ · Thu ngân, Kế toán, Thủ kho, Tiếp tân…).',
        'Dữ liệu cửa hàng: Toàn bộ danh mục hàng hóa/thực đơn/phòng, đơn bán, lịch sử tồn kho, sổ quỹ, công nợ và thông tin khách hàng/nhà cung cấp do cửa hàng tạo lập.',
      ],
    },
    {
      title: 'Điều 3. Đăng ký tài khoản, Phân quyền và Trách nhiệm bảo mật',
      body: 'Mỗi người dùng phải cung cấp email hợp lệ và bảo mật thông tin đăng nhập cá nhân.',
      bullets: [
        'Mật khẩu phải đáp ứng tiêu chuẩn tối thiểu 12 ký tự. Người dùng tự chịu trách nhiệm bảo mật mật khẩu, mã xác nhận email và phiên đăng nhập trên thiết bị của mình.',
        'Chủ cửa hàng có trách nhiệm thiết lập đúng vai trò cho nhân viên, rà soát định kỳ danh sách tài khoản được mời và thu hồi quyền ngay khi nhân sự nghỉ việc.',
        'Mọi thao tác phát sinh từ tài khoản nhân viên hợp lệ trong phạm vi được phân quyền đều được ghi nhận vào Nhật ký hoạt động của cửa hàng.',
      ],
    },
    {
      title: 'Điều 4. Mô hình kinh doanh và Phạm vi tính năng',
      body: 'Slink cung cấp 5 mô hình vận hành chuyên biệt để đảm bảo đúng quy trình ngành hàng:',
      bullets: [
        'Quán cà phê / Đồ uống: Quản lý thực đơn, gọi món tại quầy & mã QR tại bàn, màn hình pha chế (Bar), định lượng nguyên liệu và chốt ca thu ngân.',
        'Nhà hàng phục vụ bàn: Sơ đồ bàn theo khu vực, tách/gộp bàn, gửi lệnh bếp (KDS), đặt bàn và thanh toán theo lượt phục vụ.',
        'Khách sạn / Lưu trú: Sơ đồ phòng 4 trạng thái, tính giá theo giờ/đêm, nhận/trả phòng, điều phối buồng phòng và báo cáo chốt ngày.',
        'Shop thời trang / Bán lẻ: Quản lý biến thể Màu × Size, mã vạch & in tem, đặt cọc giữ hàng, đổi trả và tra cứu bảo hành theo Serial/IMEI.',
        'Đại lý / Bán sỉ: Báo giá nhanh, bảng giá theo cấp đại lý, giao hàng nhiều đợt, theo dõi hạn mức và tuổi nợ phải thu.',
        'Để giữ toàn vẹn dữ liệu nghiệp vụ, sau khi Chủ cửa hàng hoàn tất thiết lập và khóa mô hình kinh doanh cho cửa hàng, các công cụ không thuộc ngành hàng sẽ không hiển thị lẫn lộn.',
      ],
    },
    {
      title: 'Điều 5. Quyền sở hữu dữ liệu và Cam kết tách biệt',
      body: 'Chủ cửa hàng giữ toàn quyền sở hữu đối với toàn bộ Dữ liệu cửa hàng phát sinh trong quá trình vận hành.',
      bullets: [
        'Slink thực hiện cô lập dữ liệu nghiêm ngặt theo từng cửa hàng ở tầng cơ sở dữ liệu (Row-Level Security). Một cửa hàng không thể truy cập hoặc xem dữ liệu của cửa hàng khác.',
        'Slink cam kết không tự ý chèn dữ liệu mẫu, giao dịch giả lập hay đơn hàng thử nghiệm vào cửa hàng vận hành thật của khách hàng.',
        'Slink không bán, cho thuê hoặc khai thác thương mại danh sách khách hàng và doanh thu của cửa hàng.',
      ],
    },
    {
      title: 'Điều 6. Tiền tệ VND nguyên, VietQR và Hóa đơn điện tử',
      body: 'Slink thiết kế luồng tính toán tài chính minh bạch và bảo toàn số học:',
      bullets: [
        'Mọi giá bán, giá vốn, chiết khấu, thu chi và công nợ đều được lưu trữ và tính toán bằng số nguyên Việt Nam Đồng (VND), loại bỏ sai số làm tròn thập phân.',
        'Tính năng VietQR tạo mã chuyển khoản trực tiếp vào tài khoản ngân hàng do Chủ cửa hàng khai báo theo chuẩn NAPAS/EMVCo; Slink không thu hộ hay giữ tiền giao dịch bán hàng thay cho cửa hàng.',
        'Biên nhận hoặc phiếu tạm tính in từ Slink phục vụ đối chiếu tại điểm bán. Việc phát hành hóa đơn điện tử có mã của cơ quan thuế thực hiện theo Nghị định 70/2025/NĐ-CP và Nghị định 254/2026/NĐ-CP thông qua nhà cung cấp HĐĐT kết nối hợp lệ do cửa hàng cấu hình.',
      ],
    },
    {
      title: 'Điều 7. Hành vi bị nghiêm cấm',
      body: 'Người dùng không được thực hiện các hành vi sau khi sử dụng Slink:',
      bullets: [
        'Lợi dụng phần mềm để kinh doanh hàng hóa, dịch vụ bị pháp luật Việt Nam nghiêm cấm hoặc thực hiện gian lận thuế, rửa tiền.',
        'Thử nghiệm xâm nhập trái phép, vượt qua rào cản phân quyền, thu thập dữ liệu tự động quy mô lớn (scraping) hoặc gây quá tải hạ tầng Slink.',
        'Chia sẻ trái phép tài khoản quản trị cho bên không có thẩm quyền hoặc làm giả chứng từ thanh toán khi nâng cấp gói.',
      ],
    },
    {
      title: 'Điều 8. Quyền sở hữu trí tuệ',
      body: 'Mã nguồn, giao diện, cấu trúc dữ liệu, biểu tượng, nhãn hiệu “Slink” và tài liệu hướng dẫn thuộc quyền sở hữu trí tuệ hợp pháp của Slink. Khách hàng được cấp quyền sử dụng (license) không độc quyền, không chuyển nhượng trong thời gian sử dụng dịch vụ.',
    },
    {
      title: 'Điều 9. Giới hạn trách nhiệm và Trường hợp bất khả kháng',
      body: 'Slink duy trì mức độ sẵn sàng cao nhất nhưng được miễn trừ trách nhiệm đối với thiệt hại gián tiếp phát sinh từ lỗi đường truyền Internet tại điểm bán, phần cứng máy in/máy quét bên thứ ba, sai sót nhập liệu từ phía nhân viên hoặc các sự kiện bất khả kháng theo quy định pháp luật. Trong mọi trường hợp, mức bồi thường tối đa của Slink không vượt quá tổng phí dịch vụ gói Pro mà cửa hàng đã thanh toán trong 03 tháng gần nhất.',
    },
    {
      title: 'Điều 10. Chấm dứt sử dụng, Sửa đổi điều khoản và Giải quyết tranh chấp',
      body: 'Chủ cửa hàng có quyền xuất dữ liệu và yêu cầu đóng tài khoản bất kỳ lúc nào. Slink có thể cập nhật Điều khoản để phù hợp với quy định pháp luật và thông báo trước tối thiểu 15 ngày qua ứng dụng hoặc email cho các thay đổi trọng yếu. Mọi tranh chấp phát sinh được ưu tiên thương lượng; nếu không thành công sẽ giải quyết tại Tòa án có thẩm quyền tại Việt Nam theo pháp luật Việt Nam.',
    },
  ];

  const PRIVACY_SECTIONS = [
    {
      title: 'Điều 1. Cơ sở pháp lý và Cam kết tuân thủ',
      body: 'Chính sách này giải thích cách Slink thu thập, lưu trữ, bảo vệ và xử lý dữ liệu cá nhân tuân thủ đầy đủ Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 và Nghị định 356/2025/NĐ-CP (có hiệu lực từ ngày 01/01/2026).',
    },
    {
      title: 'Điều 2. Phân loại dữ liệu cá nhân được thu thập',
      body: 'Slink chỉ thu thập dữ liệu tối thiểu cần thiết để vận hành hệ thống bán hàng và xác thực an toàn:',
      bullets: [
        'Dữ liệu cá nhân cơ bản của người dùng tài khoản: Họ tên hiển thị, địa chỉ email, số điện thoại cửa hàng, vai trò nhân sự, nhật ký đăng nhập và thông tin phiên thiết bị.',
        'Dữ liệu kinh doanh do cửa hàng tự nhập: Tên, số điện thoại, địa chỉ giao hàng của khách mua/nhà cung cấp và lịch sử đơn hàng/công nợ của cửa hàng.',
        'Thông tin thanh toán gói dịch vụ: Mã tham chiếu đơn hàng payOS hoặc mã đối soát VietQR, số tiền và trạng thái giao dịch. Slink KHÔNG lưu số thẻ tín dụng, mã CVV hay mật khẩu ngân hàng của người dùng.',
      ],
    },
    {
      title: 'Điều 3. Mục đích và Cơ sở xử lý dữ liệu',
      body: 'Dữ liệu cá nhân chỉ được xử lý phục vụ trực tiếp cho các mục đích hợp pháp sau:',
      bullets: [
        'Xác thực danh tính, quản lý phân quyền 5+ vai trò trong cửa hàng và ngăn chặn truy cập trái phép.',
        'Đồng bộ hóa đơn hàng, tồn kho, ca thu ngân, sổ quỹ và báo cáo đa thiết bị theo thời gian thực.',
        'Cung cấp tính năng VietQR, hỗ trợ kết xuất dữ liệu phục vụ kê khai thuế/hóa đơn điện tử theo yêu cầu của Chủ cửa hàng.',
        'Gửi email giao dịch bắt buộc (xác nhận đăng ký, đổi mật khẩu, lời mời nhân viên, thông báo gia hạn gói) và xử lý yêu cầu hỗ trợ kỹ thuật.',
      ],
    },
    {
      title: 'Điều 4. Cookie phiên làm việc và Lưu trữ ngoại tuyến (Offline PWA)',
      body: 'Slink sử dụng cookie HttpOnly/SameSite và mã CSRF để bảo vệ phiên đăng nhập, không sử dụng cookie quảng cáo hay theo dõi chéo trang web. Trên trình duyệt hoặc thiết bị bán hàng, Slink chỉ lưu bộ nhớ đệm hiển thị và hàng đợi đồng bộ ngoại tuyến có phạm vi gắn theo tài khoản đang đăng nhập và tự động dọn sạch khi đăng xuất.',
    },
    {
      title: 'Điều 5. Thời hạn lưu trữ và Xóa/Ẩn danh dữ liệu',
      body: 'Dữ liệu được lưu trữ trong suốt thời gian cửa hàng còn hoạt động. Sau khi Chủ cửa hàng gửi yêu cầu xóa tài khoản hợp lệ qua /yeu-cau-du-lieu hoặc kênh hỗ trợ, Slink xác minh danh tính và thực hiện xóa hoặc ẩn danh dữ liệu cá nhân trong vòng tối đa 72 giờ làm việc, trừ phần chứng từ kế toán/giao dịch mà pháp luật về thuế và kế toán yêu cầu lưu trữ theo thời hạn luật định.',
    },
    {
      title: 'Điều 6. Chia sẻ với Bên xử lý phụ và Chuyển dữ liệu xuyên biên giới',
      body: 'Slink chỉ chia sẻ dữ liệu trong phạm vi tối thiểu với các nhà cung cấp hạ tầng kỹ thuật đáng tin cậy đã ký cam kết bảo mật (xem chi tiết tại Thỏa thuận xử lý dữ liệu DPA /legal/dpa): Supabase (cơ sở dữ liệu PostgreSQL), Render (máy chủ ứng dụng), Resend (gửi email hệ thống) và payOS (cổng thanh toán gói dịch vụ khi bạn chủ động chọn). Trường hợp hạ tầng đám mây đặt ngoài lãnh thổ Việt Nam, Slink thực hiện đầy đủ hồ sơ đánh giá tác động chuyển dữ liệu ra nước ngoài theo Nghị định 356/2025/NĐ-CP.',
    },
    {
      title: 'Điều 7. Biện pháp bảo vệ kỹ thuật và Tổ chức',
      body: 'Slink áp dụng phòng vệ nhiều lớp để bảo vệ dữ liệu khỏi truy cập, sửa đổi hoặc rò rỉ trái phép:',
      bullets: [
        'Mã hóa toàn bộ đường truyền qua HTTPS/TLS; mật khẩu được băm bằng thuật toán scrypt với salt ngẫu nhiên và chống tấn công vét cạn (rate limit + khóa tạm thời).',
        'Cô lập dữ liệu đa cửa hàng bằng PostgreSQL Row-Level Security (RLS), xác thực CSRF hai lớp và thu hồi phiên thiết bị từ xa.',
        'Sao lưu tự động định kỳ được mã hóa AES-256-GCM và ghi nhận Nhật ký bảo mật cho mọi sự kiện đăng nhập, đổi mật khẩu, mời nhân viên.',
      ],
    },
    {
      title: 'Điều 8. Quy trình ứng phó và Thông báo sự cố dữ liệu',
      body: 'Khi phát hiện bất kỳ dấu hiệu xâm nhập hoặc vi phạm dữ liệu cá nhân nào, Slink kích hoạt ngay quy trình cô lập, khắc phục và gửi thông báo tới Chủ cửa hàng bị ảnh hưởng cũng như cơ quan quản lý nhà nước có thẩm quyền trong vòng tối đa 72 giờ theo đúng quy định của Luật 91/2025/QH15.',
    },
    {
      title: 'Điều 9. Quyền của Chủ thể dữ liệu',
      body: 'Theo Luật 91/2025/QH15, bạn có đầy đủ các quyền sau đối với dữ liệu cá nhân của mình:',
      bullets: [
        'Quyền được biết, quyền đồng ý hoặc rút lại sự đồng ý xử lý dữ liệu.',
        'Quyền truy cập, xem lại và tự xuất toàn bộ dữ liệu cửa hàng định dạng CSV bất kỳ lúc nào.',
        'Quyền yêu cầu chỉnh sửa, xóa, hạn chế hoặc phản đối xử lý dữ liệu thông qua trang /yeu-cau-du-lieu.',
        'Quyền khiếu nại hoặc khởi kiện theo quy định pháp luật nếu quyền bảo vệ dữ liệu bị xâm phạm.',
      ],
    },
    {
      title: 'Điều 10. Thông tin liên hệ Bộ phận Bảo vệ Dữ liệu (DPO)',
      body: 'Mọi thắc mắc hoặc yêu cầu thực hiện quyền đối với dữ liệu cá nhân vui lòng gửi về Bộ phận Bảo vệ Dữ liệu Slink qua trang /yeu-cau-du-lieu hoặc mục Liên hệ (/lien-he). Yêu cầu hợp lệ được phản hồi trong vòng 24 giờ và giải quyết dứt điểm tối đa 72 giờ làm việc.',
    },
  ];

  const PAYMENT_POLICY_SECTIONS = [
    {
      title: 'Điều 1. Đơn vị tiền tệ và Bảng giá niêm yết',
      body: 'Tất cả gói dịch vụ Slink đều được niêm yết và thu bằng đồng Việt Nam (VND) nguyên. Biểu phí chi tiết theo từng chu kỳ (1 tháng, 6 tháng, 12 tháng) được công khai minh bạch tại trang Gói Slink (/goi-slink) trước khi bạn xác nhận thanh toán.',
    },
    {
      title: 'Điều 2. Các phương thức thanh toán được hỗ trợ',
      body: 'Chủ cửa hàng có thể lựa chọn một trong hai phương thức chính thức ngay tại /goi-slink:',
      bullets: [
        'Thanh toán trực tuyến qua cổng payOS: Hỗ trợ quét QR ngân hàng/ứng dụng thanh toán; hệ thống kích hoạt tự động ngay khi nhận xác nhận giao dịch thành công.',
        'Chuyển khoản ngân hàng VietQR theo mã tham chiếu: Hiển thị đúng số tài khoản thụ hưởng, số tiền và nội dung chuyển khoản bắt buộc; đơn vị đối soát và kích hoạt trong vòng 15–60 phút trong giờ làm việc.',
      ],
    },
    {
      title: 'Điều 3. Kích hoạt, Nâng cấp và Cộng dồn thời hạn',
      body: 'Khi gia hạn hoặc chuyển sang chu kỳ dài hơn khi gói Pro hiện tại vẫn còn hạn sử dụng, số ngày còn lại sẽ được hệ thống cộng dồn tự động vào chu kỳ mới để bảo đảm quyền lợi tối đa cho cửa hàng.',
    },
    {
      title: 'Điều 4. Dùng thử miễn phí, Ân hạn 3 ngày và Bảo toàn dữ liệu',
      body: 'Mỗi cửa hàng khởi tạo mới được hưởng giai đoạn dùng thử miễn phí với đầy đủ tính năng mô hình đã chọn:',
      bullets: [
        'Khi hết thời hạn dùng thử hoặc gói Pro, Slink áp dụng 03 ngày ân hạn để Chủ cửa hàng chủ động gia hạn mà không bị gián đoạn ngay lập tức.',
        'Sau thời gian ân hạn nếu chưa gia hạn, cửa hàng chuyển sang gói Miễn phí: toàn bộ dữ liệu sản phẩm, đơn hàng, khách hàng và công nợ được giữ nguyên vô thời hạn, chỉ giới hạn một số tiện ích nâng cao cho tới khi gia hạn lại.',
      ],
    },
    {
      title: 'Điều 5. Mã khuyến mãi, Ưu đãi giới thiệu và Chứng từ',
      body: 'Mã khuyến mãi và ưu đãi giới thiệu hợp lệ được tính giảm trừ trực tiếp trên màn hình tạo giao dịch trước khi chuyển khoản. Chứng từ thanh toán và hóa đơn điện tử tuân thủ Nghị định 254/2026/NĐ-CP và Nghị định 70/2025/NĐ-CP.',
    },
    {
      title: 'Điều 6. Điều kiện và Quy trình hoàn tiền',
      body: 'Slink áp dụng cơ chế hoàn tiền minh bạch trong các trường hợp cụ thể:',
      bullets: [
        'Hoàn 100% giá trị gói đã thanh toán trong vòng 07 ngày đầu nếu phát sinh lỗi kỹ thuật nghiêm trọng từ phía hệ thống Slink khiến cửa hàng không thể vận hành và không khắc phục được trong 48 giờ.',
        'Hoàn 100% phần chênh lệch nếu khách hàng chuyển khoản thừa hoặc thanh toán trùng lặp cho cùng một kỳ gia hạn.',
        'Thời gian xử lý hoàn tiền về đúng tài khoản nguồn: từ 03 đến 07 ngày làm việc sau khi hai bên xác nhận biên bản đối soát.',
      ],
    },
    {
      title: 'Điều 7. Giao dịch cần đối soát và Khiếu nại',
      body: 'Nếu giao dịch chuyển khoản sai nội dung tham chiếu, quá hạn phiên payOS hoặc trạng thái hiển thị “Cần đối soát”, người dùng có thể bấm nút “Kiểm tra giao dịch” tại /goi-slink hoặc gửi mã giao dịch kèm ảnh biên lai qua Cài đặt → Hỗ trợ kỹ thuật để được đối chiếu ngay.',
    },
    {
      title: 'Điều 8. Điều chỉnh biểu phí dịch vụ',
      body: 'Trong trường hợp có điều chỉnh bảng giá cho chu kỳ mới, Slink cam kết thông báo công khai trên hệ thống và qua email cho Chủ cửa hàng trước ít nhất 30 ngày. Các kỳ đã thanh toán trước thời điểm điều chỉnh không bị ảnh hưởng.',
    },
  ];

  const SERVICE_POLICY_SECTIONS = [
    {
      title: 'Điều 1. Cam kết mức độ sẵn sàng hệ thống (Uptime SLA)',
      body: 'Slink vận hành trên kiến trúc đám mây dự phòng và đặt mục tiêu thời gian hoạt động liên tục tối thiểu 99,5% mỗi tháng (không tính thời gian bảo trì định kỳ đã được thông báo trước hoặc sự cố bất khả kháng từ nhà mạng viễn thông).',
    },
    {
      title: 'Điều 2. Khả năng vận hành ngoại tuyến và Đa thiết bị',
      body: 'Slink hỗ trợ trình duyệt máy tính, thiết bị di động (iOS/Android PWA) và ứng dụng Android 10+. Khi kết nối Internet tại quầy bị chập chờn, ứng dụng giữ tạm hàng đợi chứng từ cục bộ và tự động đồng bộ lại lên máy chủ ngay khi mạng ổn định.',
    },
    {
      title: 'Điều 3. Sao lưu dữ liệu và Khôi phục sự cố',
      body: 'Cơ sở dữ liệu được sao lưu định kỳ tự động hàng ngày với mã hóa AES-256-GCM và lưu giữ bản sao độc lập nhằm bảo đảm khả năng khôi phục dữ liệu (RPO ≤ 24 giờ, RTO mục tiêu ≤ 4 giờ) khi xảy ra sự cố hạ tầng nghiêm trọng.',
    },
    {
      title: 'Điều 4. Kênh hỗ trợ và Thời gian phản hồi (SLA)',
      body: 'Đội ngũ CSKH và kỹ thuật Slink làm việc từ 08:30 đến 21:00 tất cả các ngày trong tuần (Thứ 2 – Chủ nhật) qua hệ thống Phiếu hỗ trợ trong phần Cài đặt, email chính thức và các kênh niêm yết tại /lien-he:',
      bullets: [
        'Mức độ P1 (Khẩn cấp — gián đoạn thanh toán, không thể đăng nhập hoặc lỗi hệ thống diện rộng): Phản hồi lần đầu trong vòng ≤ 1 giờ.',
        'Mức độ P2 (Ảnh hưởng vận hành tại một cửa hàng — lỗi đồng bộ, phân quyền hoặc phiếu in): Phản hồi lần đầu trong vòng ≤ 4 giờ làm việc.',
        'Mức độ P3 (Tư vấn nghiệp vụ, hướng dẫn thiết lập và góp ý tính năng): Phản hồi trong vòng ≤ 24 giờ làm việc.',
      ],
    },
    {
      title: 'Điều 5. Bảo trì và Nâng cấp phiên bản',
      body: 'Các đợt bảo trì nâng cấp có khả năng gây gián đoạn ngắn sẽ được sắp xếp vào khung giờ thấp điểm ban đêm và thông báo trước trên banner ứng dụng hoặc email cho Chủ cửa hàng.',
    },
    {
      title: 'Điều 6. Yêu cầu thiết bị và Giới hạn hỗ trợ phần cứng',
      body: 'Slink tương thích tốt với các trình duyệt hiện đại (Chrome, Edge, Safari) và máy in nhiệt chuẩn ESC/POS 58mm/80mm hoặc in qua trình duyệt. Slink hỗ trợ cấu hình phần mềm kết nối nhưng không chịu trách nhiệm bảo hành vật lý đối với thiết bị phần cứng do bên thứ ba sản xuất.',
    },
    {
      title: 'Điều 7. Khiếu nại chất lượng dịch vụ',
      body: 'Mọi phản ánh về chất lượng dịch vụ hoặc thái độ hỗ trợ có thể gửi trực tiếp tới kênh quản trị tại /lien-he kèm mã phiếu hỗ trợ để được rà soát và phản hồi bằng văn bản trong vòng 48 giờ.',
    },
  ];

  const DPA_SECTIONS = [
    {
      title: 'Điều 1. Phân định vai trò pháp lý theo Luật 91/2025/QH15',
      body: 'Thỏa thuận xử lý dữ liệu (DPA) này cấu thành phụ lục không tách rời của Điều khoản sử dụng Slink. Trong phạm vi dữ liệu khách hàng cuối, nhân sự và sổ sách mà cửa hàng tạo lập trên Slink: Chủ cửa hàng là Bên Kiểm soát dữ liệu (Data Controller) và Slink là Bên Xử lý dữ liệu (Data Processor).',
    },
    {
      title: 'Điều 2. Bản chất, Phạm vi và Thời hạn xử lý',
      body: 'Slink chỉ lưu trữ, sao lưu, hiển thị và đồng bộ hóa dữ liệu trong suốt thời gian tài khoản cửa hàng còn hiệu lực nhằm mục đích duy nhất là cung cấp đúng các chức năng vận hành bán hàng theo mô hình kinh doanh đã chọn.',
    },
    {
      title: 'Điều 3. Nghĩa vụ bảo mật của Bên Xử lý dữ liệu',
      body: 'Slink cam kết tuân thủ các nghĩa vụ bắt buộc sau đối với dữ liệu do cửa hàng ủy thác:',
      bullets: [
        'Chỉ xử lý dữ liệu theo đúng cấu hình và thao tác hợp lệ từ Chủ cửa hàng và nhân sự được ủy quyền.',
        'Bảo đảm nhân sự kỹ thuật được tiếp cận hệ thống phải ký cam kết bảo mật và chỉ truy cập ở mức tối thiểu khi xử lý sự cố theo yêu cầu.',
        'Tuyệt đối không tự ý tiết lộ, mua bán hoặc sử dụng dữ liệu kinh doanh của cửa hàng cho mục đích quảng cáo của bên thứ ba.',
      ],
    },
    {
      title: 'Điều 4. Biện pháp an toàn kỹ thuật và Tổ chức (TOMs)',
      body: 'Slink duy trì thường xuyên các biện pháp bảo vệ gồm: mã hóa đường truyền TLS, mã hóa mật khẩu scrypt, kiểm soát truy cập theo cửa hàng bằng PostgreSQL RLS, chống tấn công CSRF, kiểm soát phiên đăng nhập và mã hóa bản sao lưu AES-256-GCM.',
    },
    {
      title: 'Điều 5. Danh sách Bên xử lý phụ (Sub-processors)',
      body: 'Để vận hành hạ tầng ổn định, Slink sử dụng các Bên xử lý phụ đạt chuẩn bảo mật công nghiệp sau đây và yêu cầu các bên này duy trì mức bảo vệ tương đương:',
      bullets: [
        'Supabase: Dịch vụ lưu trữ cơ sở dữ liệu PostgreSQL quản trị.',
        'Render: Hạ tầng máy chủ chạy ứng dụng Web và API Slink.',
        'Resend: Dịch vụ chuyển phát email giao dịch và xác thực bảo mật.',
        'payOS: Cổng thanh toán trực tuyến khi Chủ cửa hàng thực hiện giao dịch gia hạn gói.',
      ],
    },
    {
      title: 'Điều 6. Hỗ trợ Chủ cửa hàng thực hiện quyền của Chủ thể dữ liệu',
      body: 'Khi khách hàng cuối hoặc nhân viên của cửa hàng gửi yêu cầu truy cập, chỉnh sửa hoặc xóa thông tin cá nhân, Chủ cửa hàng có thể thao tác trực tiếp trên Slink hoặc gửi yêu cầu hỗ trợ qua /yeu-cau-du-lieu để Slink phối hợp xử lý đúng thời hạn.',
    },
    {
      title: 'Điều 7. Thông báo sự cố an ninh mạng và vi phạm dữ liệu',
      body: 'Trong trường hợp phát sinh sự cố an ninh ảnh hưởng tới dữ liệu thuộc quyền kiểm soát của cửa hàng, Slink sẽ thông báo cho Chủ cửa hàng trong vòng 24–72 giờ kèm mô tả phạm vi ảnh hưởng và biện pháp khắc phục đã triển khai.',
    },
    {
      title: 'Điều 8. Hoàn trả và Tiêu hủy dữ liệu khi chấm dứt dịch vụ',
      body: 'Trước khi chấm dứt hợp đồng hoặc đóng cửa hàng, Chủ cửa hàng được quyền tải về toàn bộ dữ liệu sản phẩm, đơn hàng, khách hàng và sổ quỹ dưới dạng CSV. Sau khi hoàn tất thời hạn bảo lưu tối thiểu hoặc nhận yêu cầu xóa hợp lệ, Slink sẽ xóa/ẩn danh vĩnh viễn dữ liệu khỏi hệ thống vận hành chính.',
    },
  ];

  const LEGAL_META = {
    terms: { title: 'Điều khoản sử dụng Slink', shortTitle: 'Điều khoản', docTitle: 'Điều khoản sử dụng — Slink', description: 'Điều khoản sử dụng phần mềm bán hàng đa mô hình Slink bằng số nguyên VND.', sections: TERMS_SECTIONS },
    privacy: { title: 'Chính sách bảo vệ dữ liệu cá nhân', shortTitle: 'Bảo mật dữ liệu', docTitle: 'Bảo mật & DLCN — Slink', description: 'Chính sách bảo vệ dữ liệu cá nhân Slink theo Luật 91/2025/QH15 và NĐ 356/2025/NĐ-CP.', sections: PRIVACY_SECTIONS },
    'payment-policy': { title: 'Chính sách thanh toán & Hoàn tiền', shortTitle: 'Thanh toán', docTitle: 'Chính sách thanh toán — Slink', description: 'Quy định payOS, VietQR, 3 ngày ân hạn và hoàn tiền minh bạch.', sections: PAYMENT_POLICY_SECTIONS },
    'service-policy': { title: 'Chính sách cung cấp dịch vụ & SLA', shortTitle: 'Dịch vụ & SLA', docTitle: 'Chính sách dịch vụ — Slink', description: 'Cam kết vận hành SaaS, Offline POS và SLA hỗ trợ của Slink.', sections: SERVICE_POLICY_SECTIONS },
    dpa: { title: 'Thỏa thuận xử lý dữ liệu (DPA)', shortTitle: 'Thỏa thuận DPA', docTitle: 'Thỏa thuận xử lý dữ liệu (DPA) — Slink', description: 'Phân định trách nhiệm Bên kiểm soát / Bên xử lý dữ liệu và hạ tầng lưu trữ Slink.', sections: DPA_SECTIONS },
  };

  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderLegalSectionsHtml(kind) {
    const meta = LEGAL_META[kind] || LEGAL_META.terms;
    const toc = meta.sections.map((s, idx) => `<a href='#muc-${idx + 1}'>${esc(s.title)}</a>`).join('');
    return `<div class='legal-doc'>
      <div class='legal-meta-bar'>
        <span>Hiệu lực: <strong>${esc(LAST_UPDATED)}</strong></span>
        <span>Áp dụng toàn quốc · Pháp luật Việt Nam</span>
      </div>
      <nav class='legal-toc' aria-label='Mục lục tài liệu'>
        <strong>Mục lục nhanh</strong>
        <div class='legal-toc-list'>${toc}</div>
      </nav>
      ${meta.sections.map((s, idx) => {
        const bullets = Array.isArray(s.bullets) && s.bullets.length
          ? `<ul>${s.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`
          : '';
        return `<section class='legal-section' id='muc-${idx + 1}'><h3>${esc(s.title)}</h3><p>${esc(s.body)}</p>${bullets}</section>`;
      }).join('')}
    </div>`;
  }

  function renderTopNavBar(activeKind, showHome) {
    const tabs = Object.entries(LEGAL_META)
      .map(([k, item]) => `<a class='legal-nav-tab ${k === activeKind ? 'is-active' : ''}' href='/legal/${k}'>${esc(item.shortTitle)}</a>`)
      .join('');
    return `<header class='legal-topbar'>
      <div class='legal-topbar-inner'>
        <a class='legal-brand' href='/'>
          <span class='legal-brand-mark' aria-hidden='true'>S</span>
          <span class='legal-brand-copy'><strong>Slink</strong><span>Trung tâm Pháp lý &amp; An toàn dữ liệu</span></span>
        </a>
        <div class='legal-topbar-actions'>
          ${showHome ? `<a class='legal-home-btn' href='/'>← Về Slink</a>` : ''}
        </div>
      </div>
      <nav class='legal-tab-strip' aria-label='Tài liệu pháp lý'>
        <div class='legal-tab-strip-inner'>
          ${tabs}
          <a class='legal-nav-tab ${activeKind === 'contact' ? 'is-active' : ''}' href='/lien-he'>Liên hệ</a>
        </div>
      </nav>
    </header>`;
  }

  const STANDALONE_SHARED_CSS = `
    *{box-sizing:border-box}
    body{margin:0;font-family:'Be Vietnam Pro',system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#F1F5F9;color:#0F172A;line-height:1.7;-webkit-font-smoothing:antialiased}
    .legal-topbar{background:#FFFFFF;border-bottom:1px solid #E2E8F0;position:sticky;top:0;z-index:20}
    .legal-topbar-inner{max-width:900px;margin:0 auto;padding:12px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
    .legal-brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:#0F172A}
    .legal-brand-mark{width:34px;height:34px;border-radius:10px;background:#0F6B4E;color:#FFFFFF;display:grid;place-items:center;font-weight:800;font-size:16px}
    .legal-brand-copy{display:grid;line-height:1.2}
    .legal-brand-copy strong{font-size:15px}
    .legal-brand-copy span{font-size:12px;color:#64748B}
    .legal-home-btn{display:inline-flex;align-items:center;padding:7px 14px;border-radius:9px;background:#0F6B4E;color:#FFFFFF;font-size:13px;font-weight:600;text-decoration:none}
    .legal-home-btn:hover{background:#0B573F}
    .legal-tab-strip{border-top:1px solid #F1F5F9;background:#F8FAFC}
    .legal-tab-strip-inner{max-width:900px;margin:0 auto;padding:8px 18px;display:flex;gap:6px;overflow-x:auto}
    .legal-nav-tab{flex:none;padding:6px 12px;border-radius:8px;font-size:13px;font-weight:600;color:#475569;text-decoration:none;border:1px solid transparent}
    .legal-nav-tab:hover{color:#0F172A;background:#E2E8F0}
    .legal-nav-tab.is-active{background:#ECFDF5;color:#0F6B4E;border-color:#A7F3D0}
    main{max-width:900px;margin:24px auto 48px;padding:0 16px}
    .legal-paper{background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;padding:34px 36px;box-shadow:0 2px 10px rgba(15,23,42,0.04)}
    .legal-doc-eyebrow{display:inline-block;padding:4px 10px;border-radius:999px;background:#ECFDF5;color:#0F6B4E;font-size:12px;font-weight:700;margin-bottom:10px}
    h1{margin:0 0 8px;font-size:clamp(22px,3vw,30px);line-height:1.25;color:#0F172A;letter-spacing:-0.015em}
    .legal-lead{margin:0 0 18px;font-size:15px;color:#475569}
    .legal-meta-bar{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:10px 14px;border-radius:10px;background:#F8FAFC;border:1px solid #E2E8F0;font-size:13px;color:#475569;margin-bottom:18px}
    .legal-toc{padding:14px 16px;border-radius:12px;background:#F8FAFC;border:1px solid #E2E8F0;margin-bottom:24px}
    .legal-toc strong{display:block;font-size:13px;color:#0F172A;margin-bottom:8px}
    .legal-toc-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:6px 14px}
    .legal-toc-list a{font-size:13px;color:#0F6B4E;text-decoration:none;font-weight:500}
    .legal-toc-list a:hover{text-decoration:underline}
    .legal-section{padding:18px 0;border-top:1px solid #E2E8F0;scroll-margin-top:110px}
    .legal-section:first-of-type{border-top:0;padding-top:4px}
    .legal-section h3{margin:0 0 8px;font-size:17px;color:#0B3A2C;line-height:1.35}
    .legal-section p{margin:0;font-size:15px;color:#1E293B}
    .legal-section ul{margin:10px 0 0;padding-left:20px;display:grid;gap:6px;font-size:14.5px;color:#334155}
    .legal-identity{margin-top:22px;padding:14px 16px;border-radius:10px;background:#F8FAFC;border:1px solid #E2E8F0;font-size:13px;color:#475569}
    .legal-footer-links{display:flex;gap:16px;flex-wrap:wrap;margin-top:20px;padding-top:16px;border-top:1px solid #E2E8F0;font-size:13.5px}
    .legal-footer-links a{color:#0F6B4E;font-weight:600;text-decoration:none}
    .legal-footer-links a:hover{text-decoration:underline}
    .contact-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px;margin-top:18px}
    .contact-card{padding:18px;border-radius:12px;background:#F8FAFC;border:1px solid #E2E8F0;display:grid;gap:6px}
    .contact-card h2{margin:0;font-size:15.5px;color:#0F172A}
    .contact-card p{margin:0;font-size:14.5px;color:#334155}
    .contact-card a{color:#0F6B4E;font-weight:600;text-decoration:none}
    @media(max-width:640px){.legal-paper{padding:22px 18px;border-radius:14px}.legal-toc-list{grid-template-columns:1fr}}
  `;

  function renderStandaloneLegalPage(kind, options) {
    const meta = LEGAL_META[kind] || LEGAL_META.terms;
    const pathSegment = '/legal/' + (LEGAL_META[kind] ? kind : 'terms');
    const title = options?.published ? options.title + ' — Slink' : meta.docTitle;
    const heading = options?.published ? options.title : meta.title;
    const description = meta.description;
    const rawOrigin = options && typeof options.origin === 'string' ? options.origin.replace(/\/+$/, '') : '';
    const canonicalUrl = rawOrigin ? `${rawOrigin}${pathSegment}` : '';
    const ogImage = rawOrigin ? `${rawOrigin}/assets/slink-og-cover.png` : '/assets/slink-og-cover.png';
    const identity = options?.identity || {};
    const identityParts = [identity.legalName, identity.registrationNumber ? `Mã số: ${identity.registrationNumber}` : '', identity.address, identity.phone ? `Hotline: ${identity.phone}` : '', identity.email].filter(Boolean);
    const jsonLd = canonicalUrl ? {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': `${canonicalUrl}#webpage`,
          name: title,
          description,
          url: canonicalUrl,
          inLanguage: 'vi',
          dateModified: options?.published?.updatedAt || LAST_UPDATED_ISO,
          isPartOf: { '@type': 'WebSite', name: 'Slink', url: `${rawOrigin}/` },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Trang chủ', item: `${rawOrigin}/` },
            { '@type': 'ListItem', position: 2, name: meta.shortTitle, item: canonicalUrl },
          ],
        },
      ],
    } : null;
    return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#0F6B4E" />
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="index,follow" />
  <meta property="og:type" content="article" />
  <meta property="og:locale" content="vi_VN" />
  <meta property="og:site_name" content="Slink" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="${esc(ogImage)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  ${canonicalUrl ? `<meta property="og:url" content="${esc(canonicalUrl)}" />\n  <link rel="canonical" href="${esc(canonicalUrl)}" />\n  <link rel="alternate" hreflang="vi-VN" href="${esc(canonicalUrl)}" />\n  <link rel="alternate" hreflang="x-default" href="${esc(canonicalUrl)}" />` : ''}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${esc(ogImage)}" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <title>${esc(title)}</title>
  ${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
  <style>${STANDALONE_SHARED_CSS}</style>
</head>
<body>
  ${renderTopNavBar(kind, true)}
  <main>
    <article class="legal-paper">
      <span class="legal-doc-eyebrow">${esc(meta.shortTitle)}</span>
      <h1>${esc(heading)}</h1>
      <p class="legal-lead">${esc(description)}</p>
      ${options?.published ? `<div class="legal-doc"><div class="legal-meta-bar"><span>Phiên bản <strong>${esc(options.published.revision)}</strong></span><span>Cập nhật: ${esc(options.published.updatedAt?.slice(0, 10))}</span></div>${typeof options.publishedMarkup === 'string' ? `<div style="overflow-wrap:anywhere">${options.publishedMarkup}</div>` : `<div style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(options.published.value.body)}</div>`}</div>` : renderLegalSectionsHtml(kind)}
      ${identityParts.length ? `<div class="legal-identity">${esc(identityParts.join(' · '))}</div>` : ''}
      <footer class="legal-footer-links">
        <a href="/huong-dan">Hướng dẫn sử dụng</a>
        <a href="/yeu-cau-du-lieu">Gửi yêu cầu dữ liệu cá nhân</a>
        <a href="/goi-slink">Bảng giá &amp; Gói dịch vụ</a>
        <a href="/lien-he">Liên hệ hỗ trợ</a>
      </footer>
    </article>
  </main>
</body>
</html>`;
  }

  function renderStandaloneContactPage(options) {
    const opts = options || {};
    const origin = String(opts.origin || '').replace(/\/+$/, '');
    const identity = opts.identity || {};
    const supportEmail = identity.email || 'support@slink.com.vn';
    const canonicalUrl = origin ? `${origin}/lien-he` : '';
    const ogImage = origin ? `${origin}/assets/slink-og-cover.png` : '/assets/slink-og-cover.png';
    const pageTitle = 'Liên hệ & Hỗ trợ — Slink';
    const description = 'Kênh liên hệ hỗ trợ kỹ thuật, thanh toán, hướng dẫn vận hành và hợp tác kinh doanh chính thức của phần mềm bán hàng Slink.';
    const jsonLd = canonicalUrl ? {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'ContactPage',
          '@id': `${canonicalUrl}#webpage`,
          name: pageTitle,
          description,
          url: canonicalUrl,
          inLanguage: 'vi',
          isPartOf: { '@type': 'WebSite', name: 'Slink', url: `${origin}/` },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Trang chủ', item: `${origin}/` },
            { '@type': 'ListItem', position: 2, name: 'Liên hệ & Hỗ trợ', item: canonicalUrl },
          ],
        },
      ],
    } : null;
    return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="theme-color" content="#0F6B4E" />
  <title>${esc(pageTitle)}</title>
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="index,follow" />
  <meta property="og:type" content="website" />
  <meta property="og:locale" content="vi_VN" />
  <meta property="og:site_name" content="Slink" />
  <meta property="og:title" content="${esc(pageTitle)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="${esc(ogImage)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  ${canonicalUrl ? `<meta property="og:url" content="${esc(canonicalUrl)}" />\n  <link rel="canonical" href="${esc(canonicalUrl)}" />\n  <link rel="alternate" hreflang="vi-VN" href="${esc(canonicalUrl)}" />\n  <link rel="alternate" hreflang="x-default" href="${esc(canonicalUrl)}" />` : ''}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(pageTitle)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${esc(ogImage)}" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  ${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
  <style>${STANDALONE_SHARED_CSS}</style>
</head>
<body>
  ${renderTopNavBar('contact', true)}
  <main>
    <article class="legal-paper">
      <span class="legal-doc-eyebrow">Hỗ trợ khách hàng</span>
      <h1>Liên hệ &amp; Hỗ trợ Slink</h1>
      <p class="legal-lead">Giờ làm việc: 08:30 – 21:00 (Thứ 2 – Chủ nhật) · Phản hồi thường kỳ ≤ 4 giờ · Sự cố thanh toán hoặc gián đoạn vận hành ≤ 1 giờ.</p>
      <div class="contact-grid">
        <section class="contact-card">
          <h2>Hỗ trợ kỹ thuật &amp; Thanh toán</h2>
          <p>Email: <a href="mailto:${esc(supportEmail)}">${esc(supportEmail)}</a></p>
          ${identity.phone ? `<p>Hotline: <strong>${esc(identity.phone)}</strong></p>` : ''}
          <p>Hoặc tạo phiếu hỗ trợ trực tiếp trong mục <strong>Cài đặt → Tài khoản</strong> để hệ thống gắn mã theo dõi tự động.</p>
        </section>
        <section class="contact-card">
          <h2>Hợp tác &amp; Pháp lý dữ liệu</h2>
          <p>Hợp tác kinh doanh: <a href="mailto:business@slink.com.vn">business@slink.com.vn</a></p>
          <p>Quyền dữ liệu cá nhân: <a href="/yeu-cau-du-lieu">Biểu mẫu yêu cầu dữ liệu →</a></p>
          ${identity.zalo ? `<p>Zalo CSKH: <a href="${esc(identity.zalo)}" rel="noreferrer">${esc(identity.zalo)}</a></p>` : ''}
          ${identity.fanpage ? `<p>Fanpage: <a href="${esc(identity.fanpage)}" rel="noreferrer">${esc(identity.fanpage)}</a></p>` : ''}
          ${identity.address ? `<p>Địa chỉ: ${esc(identity.address)}</p>` : ''}
        </section>
      </div>
      <footer class="legal-footer-links">
        <a href="/huong-dan">Hướng dẫn sử dụng</a>
        <a href="/legal/terms">Điều khoản sử dụng</a>
        <a href="/legal/privacy">Chính sách bảo vệ dữ liệu</a>
        <a href="/legal/payment-policy">Thanh toán &amp; Hoàn tiền</a>
        <a href="/legal/service-policy">Cam kết SLA</a>
        <a href="/legal/dpa">Thỏa thuận DPA</a>
      </footer>
    </article>
  </main>
</body>
</html>`;
  }

  return {
    LAST_UPDATED,
    LAST_UPDATED_ISO,
    TERMS_SECTIONS,
    PRIVACY_SECTIONS,
    PAYMENT_POLICY_SECTIONS,
    SERVICE_POLICY_SECTIONS,
    DPA_SECTIONS,
    LEGAL_META,
    renderLegalSectionsHtml,
    renderStandaloneLegalPage,
    renderStandaloneContactPage,
  };
}));
