# Slink — triển khai ứng dụng

> Xem [đánh giá production ngày 30/11/2026](acceptance/PRODUCTION_ASSESSMENT_20261130.md) để biết cấu hình Render/Supabase, CI, backup và các cổng còn mở. Các đoạn mô tả môi trường chưa được cấp trong tài liệu này phản ánh mốc chuẩn bị ban đầu.

Tài liệu này đóng gói đường chạy của ứng dụng thành container có thể đưa lên máy chủ Node tương thích Docker. Container không tạo database, không chạy migration khi khởi động và không bao gồm dữ liệu cửa hàng. Đây là nền triển khai lặp lại được; nó chưa phải một lần phát hành production đã nghiệm thu.

## Đưa sổ lô vào vận hành

Áp dụng từ `20261218103000_inventory_batch_ledger.sql`. Trước khi mở bán, người vận hành kiểm tra bằng quyền đọc được cấp cho đợt phát hành. Truy vấn dưới đây chỉ trả số cặp hàng và kho cần đối chiếu. Tài khoản bị giới hạn theo cửa hàng chỉ thấy phạm vi được cấp.

```sql
WITH compared AS (
  SELECT i.store_id, i.warehouse_id, i.product_id,
         i.on_hand - coalesce(sum(b.quantity), 0) AS remaining
  FROM inventory_balances i
  JOIN products p ON p.store_id = i.store_id AND p.id = i.product_id
  LEFT JOIN product_batches b ON b.store_id = i.store_id
    AND b.product_id = i.product_id AND b.warehouse_id = i.warehouse_id
  WHERE p.batch_tracked AND p.status = 'active'
  GROUP BY i.store_id, i.warehouse_id, i.product_id, i.on_hand
)
SELECT count(*) AS tracked,
       count(*) FILTER (WHERE remaining > 0) AS needs_assignment,
       count(*) FILTER (WHERE remaining < 0) AS exceeds_stock
FROM compared
```

1. Đối chiếu số cặp với danh sách kho thực tế. Nếu số lô vượt tồn, dừng bán mặt hàng đó và kiểm đếm, đối chiếu chứng từ cùng người phụ trách kho trước khi sửa. Không cộng bù tự động. Với hàng đã nhận còn thiếu lô, vào **Tồn kho → Lô & Hạn dùng → Tất cả lô còn tồn → Gán lô**. Nút **Nhập lô mới** chỉ dành cho hàng chưa cộng tồn. Nếu đã ghi phiếu nhập có tiền hàng hoặc công nợ, dùng **Gán lô**.
2. Chạy CI và diễn tập với dữ liệu thử, xác nhận sao lưu mã hóa còn đọc được. Phát hành từ `main` bằng `production-release.yml`. Luồng chỉ cập nhật cơ sở dữ liệu dùng `production-migrate.yml` và bản sao hợp lệ trong vòng 24 giờ. Không bật tự triển khai Render. Kiểm tra lại mã phiên bản trước migration và trước khi triển khai.
3. Giữ khoảng chuyển phiên bản ngắn, tạm ngừng ghi lô trong lúc các máy chủ cũ và mới cùng chạy. Bản cũ trừ lô trong ứng dụng. Bản mới bật xử lý tại cơ sở dữ liệu bằng `app.batch_ledger` trong từng giao dịch cửa hàng. Kiểm tra `/api/ready`, xác nhận đúng phiên bản trên Render, kiểm tra kho, hóa đơn và sổ quỹ của cửa hàng thử. Bản cũ thiếu mã chống gửi trùng phải tải lại trang hoặc cập nhật APK trước khi nhập lô.
4. Nếu cần quay lui, dừng ghi mặt hàng theo lô và giữ nguyên các cột lịch sử. Đối chiếu các phiếu đang chờ trước khi gửi tiếp. Máy chủ cũ không hiểu các đường dẫn mới cho gán lô và kiểm lô. Không nhập lại bằng phiếu khác khi chưa xác minh kết quả lần đầu. Chỉ mở lại sau khi đối chiếu tồn và xác nhận mỗi lần xuất trừ đúng một lần. Diễn tập việc này trước đợt phát hành thật.

## Phiên bản và đầu ra

- Node.js được ghim tại `.nvmrc` và trong ảnh nền container để máy phát triển, CI và runtime dùng cùng nhánh LTS.
- pnpm được ghim bằng `packageManager` trong `package.json`.
- Ảnh runtime chạy bằng người dùng không phải root, chỉ mang dependency production và mã ứng dụng cần thiết.
- Docker health check gọi `/api/ready`; instance chỉ sẵn sàng khi API có thể truy cập database.
- `GET /api/health` chỉ kiểm tra tiến trình. Dùng `/api/ready` cho readiness của traffic.

## Điều kiện bắt buộc của môi trường

1. Một máy chủ hỗ trợ container Node.js, HTTPS và inject secrets từ kho bí mật của nền tảng.
2. PostgreSQL được quản lý, có TLS được xác minh, mạng truy cập giới hạn, và hai thông tin kết nối riêng: `MIGRATION_DATABASE_URL` cho release job và `APP_DATABASE_URL` cho ứng dụng. Không chạy API bằng role migration hoặc superuser.
3. `PUBLIC_ORIGIN` là origin HTTPS thật. `EMAIL_DELIVERY_URL` là endpoint HTTPS nhận JSON `{ "to", "subject", "text" }`; `EMAIL_DELIVERY_TOKEN` là bearer secret tối thiểu 32 ký tự. Chưa có provider email thật được chọn hoặc nghiệm thu.
4. `TRUSTED_PROXY_IPS` chỉ chứa địa chỉ proxy thực tế nếu ứng dụng cần header proxy; nếu chưa biết IP/CIDR thì để trống.
5. Có chính sách sao lưu PostgreSQL và một lần phục hồi vào database tách biệt đã được diễn tập. Bản xuất CSV của Slink không thay thế backup.

Các giá trị bí mật phải được nhập từ secret manager của nơi triển khai; không tạo `.env` production trong repo hoặc đưa secret vào build argument, image, log hay workflow.

## Sao lưu PostgreSQL và diễn tập phục hồi

Slink có công cụ sao lưu logic mã hóa để tạo tệp phục hồi độc lập; công cụ này không thay thế snapshot/PITR do nhà cung cấp PostgreSQL quản lý. Production cần cả chính sách backup gốc của nhà cung cấp lẫn một bản sao mã hóa ở vùng lưu trữ riêng, có quyền truy cập hạn chế và lịch giữ bản do người vận hành chọn.

### Tạo và xác minh bản sao

- Chạy công cụ trong một job vận hành riêng có Node.js, dependency production và `pg_dump` tương thích với PostgreSQL đích. Image ứng dụng Slink không cài `pg_dump`; không chạy lịch backup bên trong web container.
- Cấp `BACKUP_DATABASE_URL` từ secret manager cho một role riêng, không phải superuser, có quyền đọc mọi bảng và `BYPASSRLS`. Role cần quyền chỉ đọc; `row_security=off` khiến bản sao thất bại thay vì âm thầm bỏ sót hàng bị lọc bởi RLS.
- Cấp `SLINK_BACKUP_ENCRYPTION_KEY` (khóa ngẫu nhiên 32 byte, base64) và `SLINK_BACKUP_KEY_ID` từ secret manager. Giữ các phiên bản khóa cũ trong thời gian các bản sao cần chúng còn hiệu lực; không lưu khóa trong kho chứa backup hoặc repo.
- Đặt `SLINK_BACKUP_DIR` vào volume/object storage riêng đã mã hóa khi lưu và giới hạn quyền đọc. Mặc định cục bộ là `.local-data/backups`, đường dẫn này được Git bỏ qua nhưng vẫn chứa dữ liệu nhạy cảm.
- Đặt `PG_DUMP_BIN` nếu `pg_dump` không có trong `PATH`, sau đó chạy `pnpm db:backup`. Lệnh tạo custom archive bằng cách mã hóa AES-256-GCM khi đang truyền dữ liệu, ký manifest bằng HMAC-SHA-256 và ghi SHA-256, rồi công bố tên tệp sau khi hoàn tất. Không có plaintext archive trung gian được ghi ra đĩa.
- Xác minh mã hóa, chữ ký manifest và checksum bằng `pnpm db:backup:verify -- <đường-dẫn-manifest>`. Sao chép cả archive và manifest tới vùng lưu trữ riêng. Thông tin URL kết nối không nằm trong manifest hoặc dòng lệnh của `pg_dump`.

Không coi một job exit code 0 là bằng chứng phục hồi. Trước khi phát hành, dựng một PostgreSQL đích tạm riêng và tạo database mới từ `template0` để tránh các đối tượng cài thêm trong `template1`; cấp quyền `CREATE` trên database đích và schema `public` nếu schema này đã tồn tại cho role `slink_migrator`, đồng thời tạo trước các role được ACL trong archive tham chiếu, tối thiểu `slink_app` và role backup. Lệnh restore dùng `slink_migrator` không phải superuser để các đối tượng khôi phục thuộc role chạy migration. Dùng endpoint đã xác minh TLS cho đích từ xa; không đặt `APP_DATABASE_URL` làm biến backup/restore. Tài liệu PostgreSQL cũng khuyến nghị `template0` khi nạp archive vào database mới để đảm bảo database ban đầu trống ([pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html)).

### Phục hồi có kiểm soát

1. Chọn môi trường tách khỏi dữ liệu đang phục vụ và tạo database phục hồi mới từ `template0`; chuẩn bị sẵn các role được archive tham chiếu. `RESTORE_DATABASE_URL` phải đăng nhập bằng `slink_migrator` không phải superuser. Công cụ không tạo hoặc xóa database, không dùng `--clean`, kiểm tra database phải trống và nạp trong một transaction.
2. Cấp đúng khóa theo `SLINK_BACKUP_KEY_ID`, đặt `RESTORE_DATABASE_URL`, `SLINK_RESTORE_CONFIRM_DATABASE` bằng chính xác tên database đích, `SLINK_RESTORE_ALLOW_EMPTY_TARGET=YES`; nếu đích từ xa, đặt thêm `SLINK_RESTORE_ALLOW_REMOTE=YES` sau khi xác nhận đó là môi trường phục hồi cô lập. `PG_RESTORE_BIN` có thể chỉ rõ `pg_restore`.
3. Chạy `pnpm db:restore -- <đường-dẫn-manifest>`. Công cụ kiểm tra SHA-256 và thẻ xác thực GCM trước kết nối, từ chối PostgreSQL cũ hơn nguồn, từ chối đích có bảng/sequence/routine/schema/extension ứng dụng, và chỉ dùng `pg_restore --single-transaction --exit-on-error`.
4. Sau restore, chạy migration release job với `MIGRATION_DATABASE_URL`, kiểm tra `/api/ready`, đăng nhập tài khoản diễn tập, đối soát số lượng bản ghi và các ledger tổng hợp với thời điểm backup, rồi ghi lại thời gian phục hồi và lượng dữ liệu mất tối đa theo chính sách đã duyệt. Chỉ một người vận hành mới được quyết định chuyển traffic.

Các lệnh cần thiết:

```text
pnpm db:backup
pnpm db:backup:verify -- <đường-dẫn-manifest>
pnpm db:restore -- <đường-dẫn-manifest>
```

Không chạy restore vào database đang phục vụ. Chưa có endpoint sản xuất, secret manager, scheduler/retention, offsite storage hay đợt diễn tập restore nào được cấu hình trong workspace; các script/runbook này mới là phần chuẩn bị, không phải bằng chứng cổng phục hồi đã đạt.

## Tạo ảnh và chạy migration

Tạo ảnh từ root của repo:

```text
docker build --pull --tag slink:<release> .
```

Đẩy ảnh lên registry riêng của môi trường đã được chọn. Trước khi khởi động phiên bản ứng dụng mới, chạy một release job một lần bằng đúng ảnh đó và chỉ cấp cho job các biến `NODE_ENV=production`, `PG_SSL=true`, `MIGRATION_DATABASE_URL`:

```text
node server/migrate.js
```

Sau khi migration thành công, khởi chạy container ứng dụng với `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT`, `PG_SSL=true`, `APP_DATABASE_URL`, `PUBLIC_ORIGIN`, `EMAIL_DELIVERY_URL`, `EMAIL_DELIVERY_TOKEN`, và các cấu hình pool/proxy đã xác minh. Không cấp `MIGRATION_DATABASE_URL` cho tiến trình web nếu nền tảng hỗ trợ tách secrets theo job.

Nền tảng cần gửi traffic tới cổng `PORT`, dùng `/api/ready` làm readiness check, giữ instance phục vụ khi health check tạm lỗi theo chính sách của nền tảng, và chấm dứt TLS tại ingress tin cậy. Mở địa chỉ HTTPS sau triển khai và xác nhận `/api/ready` trả `{"status":"ready"}` trước khi tiếp tục nghiệm thu.

## Phát hành, khôi phục và rollback

- Chỉ chạy migration sau khi backup gần nhất thành công; lưu mã ảnh và đầu ra migration cùng release.
- Chạy migration trước khi thay phiên bản ứng dụng. Mỗi migration phải tương thích phiên bản ứng dụng đang chạy trong giai đoạn rollout; không phát hành thay đổi schema phá hủy khi chưa có quy trình chuyển đổi và phục hồi.
- Chuyển traffic sang phiên bản mới sau khi health check và kiểm tra đăng nhập/đọc dữ liệu đạt.
- Nếu ứng dụng lỗi, chuyển lại ảnh ứng dụng đã biết tốt. Không tự động khôi phục database hoặc xóa migration đã chạy; thực hiện restore theo runbook đã được diễn tập và chỉ khi đã xác định phạm vi mất dữ liệu.
- Ghi lại người trực vận hành, cách xem log/monitoring, thời gian phản hồi, quy trình thông báo khách hàng và kênh hỗ trợ trước khi mở cho cửa hàng.

### Phát hành thay đổi quyền và khóa tích hợp

- Khi phát hành migration thu quyền Control Plane, chuẩn bị bản sao lưu đã xác minh và nghiệm thu staging. Dùng cửa sổ bảo trì và triển khai mã ngay sau khi migration cùng kiểm tra quyền đạt. Mã cũ đọc trực tiếp các bảng vừa bị thu quyền. Giữ sẵn bản đã tương thích với quyền mới để phục hồi dịch vụ mà vẫn giữ các quyền hạn chế.
- Giữ `ALLOW_SHARED_HOST_INTEGRATIONS=false` theo mặc định. Nếu triển khai đơn cửa hàng cần bộ khóa dùng chung, đặt `SHARED_HOST_INTEGRATION_STORE_ID` trong môi trường máy chủ. Cấu hình từng nhà cung cấp phải đến từ cùng một nguồn. Quản lý khóa mã hóa riêng bằng `INTEGRATION_ENCRYPTION_KEY` và mã phiên bản. Nếu cơ sở dữ liệu còn bản mã cũ, nhập khóa giải mã cũ bằng biến `INTEGRATION_LEGACY_ENCRYPTION_KEY` hoặc cặp biến `INTEGRATION_PREVIOUS_ENCRYPTION_KEY_ID` và `INTEGRATION_PREVIOUS_ENCRYPTION_KEY`, tùy phiên bản. Lưu lại cài đặt tích hợp cho từng cửa hàng để mã hóa lại. Chỉ thu hồi khóa giải mã cũ khi đã xác minh dữ liệu đang dùng và khả năng khôi phục bản sao lưu.
- Khi gặp phiếu VietQR đã chuyển tiền nhưng mã ưu đãi hết lượt hoặc hết hiệu lực, giữ phiếu ở trạng thái chờ, đối chiếu số tiền thực nhận và ghi quyết định xử lý. Nếu cần, hoàn khoản đã chuyển hoặc thống nhất số tiền mới với khách trước khi đóng phiếu. Slink giữ nguyên tình trạng gói khi từ chối duyệt.
- Xác minh kết nối từng nhà cung cấp trong môi trường thử trước khi bật. Ứng dụng ràng buộc tên miền và IP đã kiểm tra. Khi dùng hạ tầng tự quản lý, bổ sung giới hạn đích mạng từ máy chủ hoặc qua cổng kết nối ra ngoài.
- Chỉ bật ký APK tự động sau khi môi trường `android-signing` có người duyệt độc lập, hạn chế quyền tự duyệt, đã kiểm chứng dấu vân tay chứng thư và đã nạp khóa ký riêng tư vào môi trường đó. Ký tại máy bằng khóa hiện có là đường phát hành trong thời gian chờ.

## Trạng thái hiện tại

Ảnh container và bước build CI đã được thêm vào repo, nhưng chưa thể nghiệm thu build Docker tại workspace này vì Docker engine chưa được cài/khả dụng. Chưa có hosting, registry, miền HTTPS, PostgreSQL production, email provider, monitoring hoặc backup/restore được cấp và cấu hình. Không đưa dữ liệu cửa hàng thật vào môi trường này cho tới khi các mục đó và cổng trong [`DELIVERY_ROADMAP.md`](DELIVERY_ROADMAP.md) có bằng chứng.
