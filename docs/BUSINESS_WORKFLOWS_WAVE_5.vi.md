# Slink vòng 5 · Định lượng nguyên liệu qua phục vụ bàn

## Đã làm và kiểm được
- Bật mô hình Cà phê hoặc Nhà hàng. Chủ/quản lý có quyền sửa hàng hóa vào **Phục vụ bàn → Định lượng nguyên liệu**. Chọn món không theo dõi tồn thành phẩm, rồi thêm tối đa 20 nguyên liệu theo đơn vị đang dùng trong kho. Lưu theo phiên bản để không âm thầm ghi đè thay đổi từ máy khác.
- Mỗi dòng món chụp công thức đang áp dụng lúc **thêm vào bàn**. Sửa công thức chỉ áp dụng cho dòng thêm sau đó; hai phiên bản có thể cùng xuất hiện trên một hóa đơn. Món cũ đã ghi trước nâng cấp không bị gán lại công thức.
- Trừ tồn khi **ghi nhận thanh toán**, theo số phần trên hóa đơn tại kho đang chọn; không trừ khi gửi bếp, đang pha hoặc phục vụ. Ghi phát sinh kho cho từng nguyên liệu, cùng giao dịch với hóa đơn, tiền và phần đã thanh toán của bàn. Không trừ thêm tồn thành phẩm. POS thường từ chối bán món có định lượng đang bật để không bỏ qua xuất kho.
- Hụt tồn khả dụng (đã tính phần đang giữ) từ chối cả giao dịch. Gửi lại cùng khóa sau giao dịch thành công trả cùng hóa đơn. Số lượng không qua số thực dấu phẩy động khi cộng/trừ nguyên liệu trong giao dịch.

## Bằng chứng
- Chrome desktop, dữ liệu giả trên app localhost: tự vào giao diện khai công thức 18 g cà phê, 125 mL sữa, 1 ly, 1 nắp. Tồn theo đơn vị g/mL/cái/cái: **100/500/5/5 → 82/375/4/4 → 46/125/2/2**. Phục vụ 3 ly vẫn chưa trừ tồn; hóa đơn SL-1001 30.000 ₫ và SL-1002 60.000 ₫, két 100.000 → 130.000 → 190.000 ₫, đóng bàn sau phần còn lại.
- PostgreSQL 18.6: dùng tài khoản app không vượt RLS; chạy migration hai lần. Kịch bản mới gửi trùng song song, sửa công thức giữa hai lượt ghi món, thiếu sữa, bổ sung sữa và gửi lại cùng mã; đối chiếu phát sinh kho tham chiếu hai hóa đơn, tiền két và phiên bàn.
- Ba ảnh, log Chrome, PostgreSQL và hồi quy chọn lọc nằm trong gói bàn giao. Đây không phải chứng nhận production hay kiểm toàn bộ 294 nghiệp vụ.

## Còn một phần hoặc chưa làm
- Công thức theo SKU món đơn đã có. Chưa làm tùy chọn đường/đá, kích cỡ theo nhóm trên màn bàn, topping, quy đổi nhập chai/xuất mL tự động, định lượng bán tại quầy ngoài Phục vụ bàn, sơ chế theo mẻ, hủy sau chế biến/hao hụt và tự động tính giá vốn món theo giá nhập nguyên liệu. Tính giá vốn món vẫn dùng trường giá vốn hàng hóa hiện hành.
- Nguyên liệu theo lô/serial, công thức lồng nhau và đơn vị khác đơn vị kho chưa hỗ trợ. Chưa kiểm quy trình trả/hủy hóa đơn và xử lý hoàn về kho nguyên liệu; không lấy chứng từ bán thử để kết luận phần đó hoạt động.
- Chưa kiểm giao diện thiết bị thật/Android hay dữ liệu cửa hàng đang vận hành. Không commit, push, deploy hoặc ghi vào production.

## Áp mã và chạy lại
Áp patch **tích lũy vòng 1–5** vào checkout sạch tại `2310f5dae03ab024fb2f0c9ef8edfcdfca00bccc`. Không áp chồng lên checkout đã nhận patch vòng 1–4.

```sh
git apply --check Slink-workflows-v5-tu-main.patch
git apply Slink-workflows-v5-tu-main.patch
pnpm install --frozen-lockfile
node --test --test-concurrency=1 server/test/dining-recipes.test.js
node e2e/dining-recipes-browser.js  # cần Playwright/Chromium
```

Muốn lặp lại test API với PostgreSQL thật: trong checkout, chạy migration bằng role migrator vào DB chỉ dành cho test; đặt `SLINK_WORKFLOW_NATIVE_URL` tới PostgreSQL loopback, role `slink_app`, database `slink_test_*`; không dùng DB đang vận hành.
