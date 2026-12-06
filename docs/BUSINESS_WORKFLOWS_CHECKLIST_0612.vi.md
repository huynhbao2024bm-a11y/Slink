# Slink: Bảng theo dõi toàn bộ 101 cụm nghiệp vụ (cập nhật 06/12/2026)

> Nguồn xác minh: nhánh cục bộ `codex/slink-business-workflows`, đã hoàn thành Waves 14–20 và xác minh:
> - `node --test server/test/*.test.js`: **176/176 pass** (0 fail, 0 skip).
> - Chrome Playwright E2E (`lodging-rates-browser.js`, `wholesale-pricing-browser.js`, `dining-remedy-browser.js`, `commercial-responsive.js`): **4/4 PASS**.
> - PostgreSQL 18 Native Acceptance (`scripts/postgres-native-acceptance.ps1`): **PASS** (78 migrations, RLS + `slink_app`/`slink_migrator`).
> - Ghi chú trung thực về phần phụ thuộc ngoài (ngoài phạm vi cục bộ): kết nối live với ngân hàng (VietQR webhook/máy POS thẻ ngân hàng thật), OTA real-time two-way API, truyền nhận hóa đơn điện tử lên Tổng cục Thuế, và phần cứng vật lý (máy in nhiệt ESC/POS, ngăn kéo, máy quét USB/Bluetooth) hiện có đầy đủ luồng nghiệp vụ/dữ liệu đối soát cục bộ, chưa nối credential live sản xuất.

---

## B01. Thu chi, sổ quỹ, ca và đối soát thanh toán
- **Cụm 01 (Sổ quỹ tiền mặt/ngân hàng/thu chi):** `DT-05`, `DT-06`, `DT-07`, `DT-08` → **Đạt**
- **Cụm 02 (Mở ca, chốt ca, đối soát két):** `BH-01`, `BH-29`, `DT-04` → **Đạt**
- **Cụm 03 (Doanh thu gộp/thuần, thực thu, thời điểm):** `DT-01`, `DT-02`, `DT-03`, `DT-14` → **Đạt**
- **Cụm 47 (Thanh toán hỗn hợp & từng phần):** `NH-23`, `NH-24`, `BH-07` → **Đạt**
- **Cụm 49 (Cọc, ứng trước và phân bổ):** `NH-04`, `KS-09`, `DL-20` → **Đạt**; `TT-21` (giữ hàng/cọc sửa đồ thời trang) → **Một phần** (dùng luồng đơn đặt giữ tồn + đặt cọc chung)
- **Cụm 55 (Thu chi theo quỹ/chi nhánh & khóa kỳ):** `DT-09`, `DT-20` (`/ops/finance/periods/lock`) → **Đạt**
- **Cụm 71 (QR động, thẻ & đối soát thanh toán):** `BH-04`, `DT-18` (`/ops/reconciliation`) → **Đạt (cục bộ)**; `BH-05`, `BH-06` → **Một phần (chưa nối ngân hàng/POS thẻ thật)**
- **Cụm 75 (Đối soát kênh, COD, app đồ ăn, hoa hồng OTA):** `CA-32`, `DT-19` (`/ops/reconciliation`), `KS-34` (`/lodging/kpi`) → **Đạt**

## B02. Bán hàng, quản lý đơn và đổi trả
- **Cụm 04 (Bán tại quầy & thu tiền):** `CA-01`, `BH-02`, `BH-03`, `CRM-01` → **Đạt**
- **Cụm 05 (Tra đơn & chứng từ bán hàng):** `BH-17`, `BH-18` → **Đạt**
- **Cụm 06 (Hủy đơn, trả hàng, hoàn tiền):** `BH-20`, `BH-21`, `BH-22`, `BH-23` → **Đạt**
- **Cụm 07 (Chống ghi trùng khi retry / idempotency):** `BH-15` → **Đạt**
- **Cụm 35 (Đổi hàng thời trang & hoàn sau đổi):** `TT-11`, `TT-12`, `TT-13`, `TT-14`, `BH-24` → **Đạt**
- **Cụm 43 (Điều chỉnh, trả & hoàn hàng đại lý):** `DL-26` → **Đạt**
- **Cụm 45 (Giữ & khôi phục giỏ nháp):** `CA-19`, `BH-09`, `BH-10` → **Đạt (local draft + hold)**
- **Cụm 46 (Bán ngoại tuyến & xung đột tồn):** `BH-14`, `BH-16`, `NH-27` (offline sync + conflict queue) → **Đạt**
- **Cụm 50 (Nhiều thiết bị đồng thời):** `NH-29` (khóa version lạc quan + DB row locks) → **Đạt**
- **Cụm 60 (Hàng trả bẩn/hỏng & kho cách ly):** `KH-30`, `TT-17` (`/ops/returns/unlinked` + `returns.condition_grade`/`quarantine_warehouse_id`) → **Đạt**
- **Cụm 65 (Ghi chú, nhãn & lịch sử đơn):** `BH-25` → **Đạt**
- **Cụm 89 (Trả không hóa đơn / ở chi nhánh khác):** `TT-15`, `TT-16` (`/ops/returns/unlinked`) → **Đạt**

## B03. Doanh thu, giá vốn, báo cáo và kế toán
- **Cụm 13 (Giá vốn & lãi gộp cơ bản):** `KH-36`, `DT-11`, `DT-12` → **Đạt**
- **Cụm 67 (Báo cáo vận hành theo món/SKU/ca/chi nhánh):** `CA-26`, `NH-30`, `TT-23`, `DT-15`, `DT-16`, `DT-23` → **Đạt**
- **Cụm 68 (Xuất CSV/TT152 kế toán):** `DT-21`, `DT-22` (`accounting-tt152.js`, `exports.js`) → **Đạt**
- **Cụm 98 (P&L theo kho/kênh & ngân sách):** `DT-13`, `DT-24` (`/ops/finance/pnl-by-warehouse`, `/ops/finance/budgets`) → **Đạt**

## B04. Hàng hóa, biến thể, giá, tem và khuyến mại
- **Cụm 08 (Danh mục & tra cứu):** `HH-01`, `HH-02`, `HH-07`, `HH-08`, `HH-18`, `HH-21` → **Đạt**
- **Cụm 34 (Biến thể, size/màu, SKU):** `HH-09`, `TT-01`, `TT-02`, `TT-04`, `TT-05`, `TT-06` → **Đạt**
- **Cụm 53 (Giá theo khung giờ & mùa):** `CA-13` (`/dining/menu-schedules`), `KS-05` (`/lodging/rates`) → **Đạt**
- **Cụm 62 (Mã vạch, nhiều mã vạch, tem, thiết bị):** `TT-09`, `HH-05` (`/ops/barcodes`), `HH-06`, `KH-38` → **Đạt**; `BH-19` → **Một phần (driver phần cứng cục bộ chưa nối máy in thật trong CI)**
- **Cụm 63 (Kiểm giá, duyệt ngoại lệ, lịch sử giá):** `BH-12`, `DL-09` (`/wholesale/orders/:id/approve-override`), `HH-13` → **Đạt**
- **Cụm 66 (Trùng hàng hóa, đổi mã, hợp nhất):** `HH-19`, `HH-22` → **Một phần (cảnh báo trùng SKU + cập nhật hàng loạt trong `products.js`)**
- **Cụm 70 (Ảnh sản phẩm, màu, SKU):** `HH-04`, `TT-03` (`product-images.js`) → **Đạt**
- **Cụm 79 (Combo & giảm/tặng):** `CA-12`, `HH-10`, `TT-18`, `TT-19`, `DL-12` (`promotions.js` + `wholesale-b2b.js`) → **Đạt**
- **Cụm 80 (Voucher & thẻ/ví trả trước):** `BH-13`, `TT-20`, `CA-30`, `CRM-16` (`/ops/gift-cards`) → **Đạt**
- **Cụm 83 (Phí bao bì & phụ thu phòng riêng):** `CA-27`, `NH-22` (`/dining/services/:id/fees`) → **Đạt**
- **Cụm 90 (Mùa hàng/BST & tìm size chi nhánh khác):** `TT-08`, `TT-10` (`/ops/products/:id/tax-catalog`, `/ops/inventory/health`) → **Đạt**
- **Cụm 92 (Nhập, sửa hàng loạt & ma trận):** `TT-07`, `HH-16`, `HH-17`, `CRM-25` → **Đạt**

## B05. Kho, mua hàng, nguồn cung và kiểm kê
- **Cụm 09 (Tồn đầu, khả dụng, chặn âm kho):** `KH-03`, `KH-04`, `KH-05` → **Đạt**
- **Cụm 10 (NCC & nhập trực tiếp):** `KH-06`, `KH-09` → **Đạt**
- **Cụm 11 (Kiểm kê, xuất hủy & thẻ kho):** `KH-24`, `KH-28`, `KH-35` → **Đạt**
- **Cụm 39 (Giữ hàng theo đơn & ưu tiên):** `KH-33`, `DL-13` → **Đạt**
- **Cụm 44 (Lô/hạn/serial, FEFO & cách ly):** `HH-12`, `KH-14`, `KH-15`, `KH-16`, `KH-17`, `KH-18` (`/ops/batches/:id/quarantine`, `/ops/batches/fefo-pick`) → **Đạt**
- **Cụm 56 (Đặt mua, duyệt PO, nhận nhiều đợt):** `KH-07`, `KH-08`, `KH-10`, `KH-11` → **Đạt**
- **Cụm 57 (Quy cách nhập & trả NCC):** `KH-13`, `KH-29` → **Đạt**
- **Cụm 58 (Kho & điều chuyển liên kho):** `KH-01`, `KH-19`, `KH-20`, `KH-21`, `KH-22`, `KH-23`, `TT-24` → **Đạt**
- **Cụm 59 (Kiểm kê luân phiên & đang bán):** `KH-25`, `KH-26`, `KH-27` → **Đạt**
- **Cụm 61 (Ngưỡng tồn & NCC mặc định):** `KH-31`, `HH-03` → **Đạt**
- **Cụm 91 (Kệ/ô & chi phí nhập phân bổ):** `KH-02` (`/ops/bins`), `KH-12` (`/ops/inventory/landed-cost-allocate`) → **Đạt**
- **Cụm 95 (Đề xuất bổ sung & tuổi tồn):** `KH-32`, `KH-37` (`/ops/inventory/health`) → **Đạt**

## B06. Khách hàng, chăm sóc và bảo hành
- **Cụm 16 (Hồ sơ khách & gắn đơn):** `CRM-02`, `CRM-05` → **Đạt**
- **Cụm 64 (Trùng SĐT, nhãn, phân khúc):** `CRM-04` (`/ops/crm/duplicates`), `CRM-06`, `CRM-07`, `CRM-08` → **Đạt**
- **Cụm 69 (Khiếu nại & bảo hành serial):** `CRM-20` (`/ops/crm/interactions`), `CRM-21` → **Đạt**
- **Cụm 81 (Điểm thưởng, hạng & đảo điểm):** `CA-29`, `CRM-13`, `CRM-14`, `CRM-15` → **Đạt**
- **Cụm 82 (Đồng ý / rút đồng ý marketing):** `CRM-22` (`/ops/crm/:customerId/consent`) → **Đạt**
- **Cụm 100 (Chăm sóc, gọi lại, pipeline B2B):** `CRM-17`, `CRM-18`, `CRM-19` (`/ops/crm/interactions`) → **Đạt**
- **Cụm 101 (Tỷ lệ quay lại & LTV):** `CRM-26` (`/ops/crm/metrics`) → **Đạt**

## B07. Công nợ, bán chịu và thu hồi nợ
- **Cụm 12 (Phải thu/phải trả riêng):** `DT-10` → **Đạt**
- **Cụm 41 (Bán ghi nợ, hạn mức):** `DL-21`, `DL-22`, `BH-08`, `CRM-09`, `CRM-10` → **Đạt**
- **Cụm 42 (Thu nợ, tuổi nợ, đối chiếu):** `DL-23`, `DL-24`, `DL-25` (`/wholesale/ar-statement/:customerId`), `CRM-12` → **Đạt**
- **Cụm 99 (Nhắc nợ & tuổi nợ khách lẻ):** `CRM-11` → **Đạt**

## B08. Vai trò, hóa đơn, thuế và quyền dữ liệu
- **Cụm 14 (Quyền chi nhánh, quầy, kho):** `BH-30`, `KH-39` → **Đạt**
- **Cụm 15 (Thuế suất & thuế chứng từ):** `HH-15`, `DT-17` → **Đạt**
- **Cụm 17 (HĐĐT MTT & điều chỉnh/thay thế):** `BH-31`, `BH-32` (`/ops/einvoices` cục bộ — **chưa nối chữ ký số/GDT live**) → **Đạt (cục bộ)**
- **Cụm 18 (Xuất/chỉnh sửa & ẩn danh dữ liệu khách):** `CRM-23`, `CRM-24` (`/ops/crm/:customerId/export`, `/anonymize`) → **Đạt**

## B09. Cà phê và nhà hàng (Cụm 19–26, 48, 51, 52, 72, 84, 85)
- **Cụm 19 (Khu, bàn, mở/gộp/chuyển/đóng):** `CA-02`, `NH-01`, `NH-02`, `NH-07`, `NH-08`, `NH-26` → **Đạt**
- **Cụm 20 (Mang đi & số thứ tự gọi món):** `CA-03`, `CA-05` (`queue_number` tự tăng theo ngày) → **Đạt**
- **Cụm 21 (Size, nhóm chọn, topping, ghi chú):** `CA-06`, `CA-07`, `CA-08`, `CA-09`, `CA-10` → **Đạt**
- **Cụm 22 (Dị ứng & hết món auto-86):** `CA-11`, `CA-14` → **Đạt**
- **Cụm 23 (Gửi bar/bếp, trạm & trạng thái):** `CA-15`, `CA-16`, `NH-12`, `NH-13`, `NH-14` → **Đạt**
- **Cụm 24 (Hủy, làm lại, hoàn món đã thu):** `CA-18`, `NH-18`, `NH-19` → **Đạt**
- **Cụm 25 (Ghép/tách hóa đơn & phiếu tạm tính):** `NH-09`, `NH-10`, `NH-25` (`/proforma`) → **Đạt**
- **Cụm 26 (Công thức, tiêu hao, kiểm kê NL):** `CA-20`, `CA-21`, `CA-22`, `CA-24`, `CA-25`, `HH-11`, `NH-28` → **Đạt**
- **Cụm 48 (Đặt bàn, danh sách chờ, giữ lịch):** `CA-04`, `NH-03`, `NH-05`, `NH-06`, `BH-11` → **Đạt**
- **Cụm 51 (In lại phiếu bar):** `CA-17` (`/reprint-ticket`) → **Đạt**
- **Cụm 52 (Điều phối ra món & phục vụ một phần):** `NH-16`, `NH-17` → **Đạt**
- **Cụm 72 (QR gọi món):** `CA-28` (`POST /qr-token`, `/api/public/dining-qr/:token`) → **Đạt**
- **Cụm 84 (Chia đều/theo ghế, bán theo cân, set):** `NH-11`, `NH-20` (`weightGrams`), `NH-21` → **Đạt**
- **Cụm 85 (Sơ chế theo mẻ & thứ tự đợt món):** `CA-23` (`/prep-batches`), `NH-15` (`courseName`) → **Đạt**

## B10. Khách sạn / Lưu trú (Cụm 27–33, 54, 76, 77, 78, 93, 94)
- **Cụm 27 (Loại phòng, lịch phòng, quỹ phòng, khóa trùng):** `KS-01`, `KS-02`, `KS-03`, `KS-14` → **Đạt**
- **Cụm 28 (Giá giờ / qua đêm / ngày):** `KS-04` → **Đạt**
- **Cụm 29 (Đặt, hết hạn giữ chỗ, sửa, hủy/no-show):** `KS-07`, `KS-08` (`/expire-holds`), `KS-10`, `KS-11` → **Đạt**
- **Cụm 30 (Check-in, khách đi cùng, lưu trú CA, đổi phòng, gia hạn):** `KS-15`, `KS-17`, `KS-18` (`/guests`, `/residence-report`), `KS-19`, `KS-20`, `KS-33` → **Đạt**
- **Cụm 31 (Buồng sạch/bẩn/đã kiểm & khóa kỹ thuật):** `KS-21`, `KS-23` → **Đạt**
- **Cụm 32 (Phát sinh, sổ phòng & tất toán):** `KS-24`, `KS-25`, `KS-28` → **Đạt**
- **Cụm 33 (Chốt đêm & đối soát doanh thu):** `KS-30`, `KS-31` → **Đạt**
- **Cụm 54 (Nhận sớm/trả muộn & phân công buồng):** `KS-16`, `KS-22` (`/assign-housekeeper`) → **Đạt**
- **Cụm 76 (Kênh OTA & hoa hồng):** `KS-13` (`channelSource`, `/kpi` — **chưa nối webhook OTA live**) → **Đạt (cục bộ)**
- **Cụm 77 (Gói giá & đặt đoàn allotment):** `KS-06` (`/rate-plans`), `KS-12` (`/group-blocks`) → **Đạt**
- **Cụm 78 (Tách sổ khách/công ty, giữ thẻ & trả phòng ghi nợ):** `KS-26`, `KS-27` (`/card-auth`), `KS-29` (`/checkout-debt`) → **Đạt**
- **Cụm 93 (Công suất / ADR / RevPAR):** `KS-32` (`/lodging/kpi`) → **Đạt**
- **Cụm 94 (Tài sản thất lạc & bảo trì):** `KS-35` (`/lodging/tickets`) → **Đạt**

## B11 & B12. Đại lý, bán sỉ, giao hàng & đa kênh
- **Cụm 36 (Hồ sơ đại lý & MST):** `DL-01`, `CRM-03` → **Đạt**
- **Cụm 37 (Bảng giá, bậc thang, MOQ, chiết khấu):** `DL-03`, `DL-04`, `DL-05`, `DL-10` → **Đạt**
- **Cụm 38 (Báo giá có hạn & trạng thái đơn sỉ):** `DL-06`, `DL-08` → **Đạt**
- **Cụm 40 (Soạn/giao nhiều đợt & phiếu giao):** `KH-34`, `DL-14`, `DL-16` (`/picking-status`) → **Đạt**
- **Cụm 73 (Giao hàng, COD & giao thất bại):** `BH-26`, `BH-27`, `DL-18` (`/deliveries/:id/status`) → **Đạt**
- **Cụm 74 (Đơn đa kênh & mapping SKU):** `CA-31`, `TT-22`, `HH-20`, `BH-28` (`channel-orders.js`, `channel-mappings.js` — **manual/sandbox, chưa sync live TMĐT**) → **Đạt (cục bộ)**
- **Cụm 86 (Nhiều bảng giá & nhiều điểm nhận):** `HH-14`, `DL-02` (`/wholesale/buyers`) → **Đạt**
- **Cụm 87 (Hợp đồng khung & drop-ship NCC):** `DL-07` (`/contracts`, `/call-off`), `DL-17` (`dropshipSupplierId`) → **Đạt**
- **Cụm 88 (Xuất nhiều kho & hóa đơn theo đặt/giao):** `DL-15`, `DL-19` (`billingBasis`, `warehouse_id`) → **Đạt**
- **Cụm 96 (Thưởng doanh số, hoa hồng & báo cáo đại lý):** `DL-11`, `DL-29`, `DL-30` (`/wholesale/rebates`, `/wholesale/reports`) → **Đạt**
- **Cụm 97 (Tuyến bán & nhập đơn B2B hàng loạt):** `DL-27`, `DL-28` (`/wholesale/bulk-import`) → **Đạt**
