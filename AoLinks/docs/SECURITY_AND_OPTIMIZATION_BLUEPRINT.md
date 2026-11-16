# Slink & AoLinks: Báo cáo Bảo mật Toàn diện & Kiến trúc Tối ưu hóa

> **Phạm vi & Quy tắc phối hợp:**
> - Báo cáo này được tổng hợp từ hai chuyên gia đọc-duy-nhất (**Elite Security Guardian** & **Apex Optimization Architect**) nhằm bảo vệ mã nguồn, dữ liệu tài chính/khách hàng và tối ưu hiệu năng cho cả **Slink** và **AoLinks**.
> - **Phần A (Slink Host)** là hướng dẫn chi tiết dành cho **Codex** (và các model mạnh thực thi phía Slink). Antigravity **không** chỉnh sửa bất kỳ file nào ngoài `AoLinks/`.
> - **Phần B (AoLinks Subsystem)** là hướng dẫn triển khai cho lõi Rust/Node trong `AoLinks/`.

---

# PHẦN A — HƯỚNG DẪN BẢO MẬT & TỐI ƯU CHO CODEX (SLINK HOST)

## I. Phân tích Bảo mật Slink Host (`server/`, `app.js`, `sw.js`, `Dockerfile`)

### 1. `[CRITICAL-A1]` `Dockerfile` thiếu `AoLinks/` gây crash ngay khi khởi động Container
- **Vị trí:** `server/index.js:32, 192` ↔ `Dockerfile:16-25`
- **Vấn đề:** `server/index.js:32` gọi trực tiếp `require('../AoLinks/src/http/register')`, nhưng `Dockerfile` chỉ `COPY` `node_modules`, `package.json`, file PWA gốc, `assets` và `server`. Container production sẽ lỗi `MODULE_NOT_FOUND` ngay khi boot.
- **Hướng xử lý cho Codex:**
  1. `COPY AoLinks ./AoLinks` vào `Dockerfile` và bổ sung multi-stage Rust builder biên dịch `AoLinks/rust/target/release/aolinks_napi.node` (hoặc build binary `aolinks-daemon` và cấu hình `AOLINKS_TRANSPORT=daemon`).
  2. Kiểm tra điều kiện trong `validateProductionConfig` nếu bật AoLinks mà thiếu addon/daemon URL thì fail-closed rõ ràng ngay lúc boot.

### 2. `[HIGH-A1]` Stored XSS tại Modal Chi tiết Khách hàng (`app.js:5413`)
- **Vị trí:** `app.js:5413` và `server/records.js:48`
- **Vấn đề:** `c.email` được nội suy trực tiếp không qua `esc()` vào HTML modal (`' · ' + c.email`). Regex email hiện tại `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` cho phép `< > " ' ( ) / =`, tạo lỗ hổng chèn HTML/phishing form/XSS ở trình duyệt cũ.
- **Hướng xử lý cho Codex:**
  1. Bọc `esc(c.email)` tại `app.js:5413`.
  2. Chặn ký tự HTML/control trong validation email tại `server/records.js:48`, `server/auth.js:239, 387` (`!/[<>"'\\`\u0000-\u001f\u007f]/.test(email)`).
  3. Bổ sung `scriptSrcAttr: ["'none'"]` vào Helmet CSP tại `server/index.js:113-124`.

### 3. `[HIGH-A2]` Cho phép `DEMO_DISABLE_EMAIL_VERIFICATION=true` trong `NODE_ENV=production`
- **Vị trí:** `server/index.js:68-91, 109, 230-232` và `server/auth.js:39-41, 102, 200-215, 508-526`
- **Vấn đề:** `validateProductionConfig` vẫn cho phép tắt xác minh email ở môi trường `production`, cho phép đăng ký chiếm email chưa kích hoạt và nhận quyền qua flow lời mời nhân viên (`staff.js:173`).
- **Hướng xử lý cho Codex:** Ném lỗi fatal startup trong `validateProductionConfig` nếu `env.NODE_ENV === 'production' && emailVerificationDisabled(env)`.

### 4. `[HIGH-A3]` Lỗ hổng trùng lặp Idempotency Key xuyên đơn hàng / thực thể
- **Vị trí:** `server/payments.js:173`, `server/returns.js:64-65`, `server/records.js:517, 1031, 1072`
- **Vấn đề:** Bảng `idempotency_records` khóa chính là `(store_id, actor_user_id, idempotency_key)` nhưng các route trên chỉ băm `request.body` mà **thiếu** tên thao tác (`op`) và `orderId` / `customerId` trong URL. Gửi lại cùng key sang một `orderId` khác sẽ trả response thành công của đơn cũ và bỏ qua ghi nhận thanh toán/trả hàng/ghi chú thật trên đơn mới.
- **Hướng xử lý cho Codex:** Đưa `{ op, orderId / customerId, ...body }` vào chuẩn hash idempotency của mọi route (hoặc thêm cột `scope text`).

### 5. `[MEDIUM-A1..A5]` Các điểm bảo mật quan trọng khác phía Slink
- **Brute-force Auth & `Origin` (`server/auth.js:116-122, 290, 501` & `staff.js:112`):**
  - Thêm throttle theo tài khoản (`email_normalized`) dựa trên `user_security_events`; đặt rate-limit riêng cho `/api/auth/verify-email` và `/api/invitations/:token`; trong `assertSameOrigin`, khi thiếu `PUBLIC_ORIGIN` ở non-prod vẫn đối chiếu `new URL(origin).host === request.headers.host`.
- **Rò rỉ công nợ NCC qua CSV (`server/exports.js:17, 299-312` vs `finance.js:68-71`):**
  - `stockkeeper` bị chặn xem công nợ NCC trên UI nhưng vẫn tải được `phone, email, note, balance_vnd` qua `GET /exports/suppliers`. Chuyển `suppliers` sang `FINANCE_EXPORT_ROLES` hoặc ẩn cột nhạy cảm cho `stockkeeper`.
- **Thiếu `Cache-Control: no-store` (`server/index.js:139-147`):**
  - Bắt buộc set `cache-control: no-store` và `pragma: no-cache` trong `onSend` cho toàn bộ đường dẫn `/api/*`.
- **Quyền `slink_app` & RLS trên bảng Auth (`server/migrate.js:91-142`, `pglite-runtime.js:195-200`):**
  - Bổ sung `REVOKE UPDATE, DELETE, TRUNCATE ... GRANT SELECT, INSERT` cho 6 bảng append-only lõi (`product_cost_history`, `inventory_movements`, `customer_ledger_entries`, `supplier_ledger_entries`, `cash_movements`, `audit_events`) và đồng bộ hóa `pglite-runtime.js`.
  - Bật `FORCE ROW LEVEL SECURITY` (hoặc hàm `SECURITY DEFINER` hẹp) cho `users`, `sessions`, `email_verification_tokens`, `password_reset_tokens`.
- **Lọc `store_id` tường minh & Dọn PII `localStorage` (`server/products.js:367`, `app.js:7027-7035`):**
  - Thêm `WHERE p.store_id = $1` tường minh ở `products.js:367`; xóa các khóa `slink-pending-v2:${userId}:*` nhạy cảm khi đăng xuất chủ động trên máy POS dùng chung.
- **Nhóm Low (`app.js:6714`, `sales.js:204`, `index.js:206`, `database-transport.js:8`, `container-start.js:21`):**
  - Bỏ inline `<script>` ở `printOrder` (`win.addEventListener('load', ...)` để hợp CSP); bỏ `Math.round(Number(...) * 1000)` sang parse chuỗi decimal nguyên; chỉ trả raw `error.message` với `error instanceof ApiError`; từ chối xung đột `?sslmode=` khi `PG_SSL=true`; strip mọi `\r\n` cuối biến `*_FILE`.

---

## II. Kiến trúc Tối ưu hóa Slink Host (`server/`, SQL/Postgres, `app.js`, `sw.js`)

1. **`[HIGH]` Xóa N+1 queries trong Transaction ghi (`sales.js`, `products.js`, `stock.js`, `returns.js`, `records.js`, `db.js`):**
   - `sales.js:192-209, 276-320`: Thay vòng lặp khóa từng sản phẩm và `4N` queries mỗi dòng giỏ bằng 1 câu `SELECT ... WHERE product_id = ANY($3::uuid[]) ORDER BY product_id FOR UPDATE` + batch `UNNEST` CTE (`UPDATE inventory_balances ... RETURNING` gộp `INSERT order_lines` và `inventory_movements`).
   - Áp dụng tương tự cho import 200 sản phẩm (`products.js`), kiểm kho hàng loạt (`stock.js`), và gộp `listStores` (`db.js:66-85`) thành 1 truy vấn join.
   - Tác động: Giảm ~105 roundtrip SQL → ~4 câu lệnh cho đơn hàng 20 món, giải phóng khóa tuần tự `pglite-runtime.js`.

2. **`[HIGH]` Gom multi-scan CTE trong `finance.js` / `analytics.js` & chuyển sang Keyset Pagination:**
   - `finance.js:63-88`: Tính `customer_ledger_entries` đúng 1 lần trong CTE `customer_balances` thay vì 2 subquery giống hệt nhau (`SUM` + `COUNT`) + tách `cash_movements` vào CTE trước khi join `stores`.
   - `analytics.js:15-100`: Gom `orders` trong kỳ vào 1 CTE dùng chung thay vì quét bảng `orders` 3 lần với correlated subqueries.
   - Thay `LIMIT ... OFFSET` ở `/orders`, `/audit`, `/products`, `/customers` sang keyset cursor `(sort_key, id) < ($1, $2)` và chỉ tính `COUNT(*)` khi `cursor === null`.

3. **`[HIGH]` Bổ sung Composite, Covering & Trigram Indexes (migration mới):**
   - `returns_store_order_idx ON returns (store_id, order_id, status) INCLUDE (refund_total_vnd)`
   - `refunds_store_return_idx ON refunds (store_id, return_id, status) INCLUDE (amount_vnd)`
   - `audit_events_store_occurred_idx ON audit_events (store_id, occurred_at DESC, id DESC)`
   - `cash_movements_store_source_idx ON cash_movements (store_id, source_type, source_id)`
   - `customer_ledger_store_cust_covering_idx ON customer_ledger_entries (store_id, customer_id) INCLUDE (debit_vnd, credit_vnd)`
   - `supplier_ledger_store_supp_covering_idx ON supplier_ledger_entries (store_id, supplier_id) INCLUDE (increases_payable_vnd, decreases_payable_vnd)`
   - Cân nhắc `pg_trgm` GIN indexes trên tên/SKU/SĐT cho tìm kiếm `ILIKE '%...%'` trên PostgreSQL native (bọc guard để giữ tương thích PGlite).

4. **`[HIGH]` Nén HTTP, Cache Static Asset & Tối ưu Render PWA (`server/index.js`, `sw.js`, `app.js`):**
   - Đăng ký `@fastify/compress` (Brotli + gzip, ngưỡng 1024 bytes) trong `server/index.js`.
   - Đổi `app.<hash>.js` / `styles.<hash>.css` với `Cache-Control: public, max-age=31536000, immutable` và chuyển `sw.js` sang **stale-while-revalidate** cho shell asset (giữ `/api/*` ở `no-store`). Thay `@import` Google Fonts trong `styles.css:1` sang `<link rel="preconnect">` + non-blocking stylesheet.
   - Trong `app.js`:
     - Chạy song song `Promise.all([loadWarehouses(), loadInventoryPage(...)])` trong `enterStore`/`routeTo` và `receivePurchaseOrder`.
     - Cache tĩnh `/aolinks/orchestrator/blueprint` theo phiên cửa hàng thay vì gọi lại sau mỗi lệnh thiết bị hoặc dry-run.
     - Vá DOM cục bộ cho giỏ hàng / tìm kiếm POS / bảng kết quả tự động hóa thay cho `root.innerHTML = pageHtml` toàn trang, và gắn debounce `150–250ms` + `AbortController` cho mọi ô tìm kiếm.

5. **`[MEDIUM]` Cache xác thực phiên & Stream CSV Exports:**
   - Cache LRU TTL ngắn (`5–15s`, tối đa `2,048` entries, xóa ngay khi `/logout`, `/logout-all`, đổi mật khẩu) ở `server/auth.js:94-114` để giảm tải pool DB.
   - Thay buffer 50.000 dòng trên heap tại `server/exports.js` bằng keyset chunk stream `LIMIT 1000`.

---

# PHẦN B — BẢO MẬT & TỐI ƯU NỘI BỘ `AoLinks/` _(ĐÃ HOÀN TẤT & KIỂM CHỨNG 2026-11-16)_

1. **Giải phóng Transaction DB `withStore` trước khi gọi Rust N-API / HTTP Daemon & File Log (`AoLinks/src/http/register.js`):** Đã tách `authorizeStoreRole` ra khỏi `dispatchStoreEnvelope(...)` và `writeRunLog` (kèm quyền `0o700` thư mục / `0o600` file ở `run-log.js`) để không giữ connection PostgreSQL khi tính toán DAG hoặc gọi daemon.
2. **Bảo mật `aolinks-daemon` & HTTP Keep-Alive (`AoLinks/rust/crates/aolinks-daemon/src/main.rs` & `engine.js`):**
   - Đã bắt buộc `Host` header loopback hợp lệ (`400`/`403`), bảo vệ `GET /health` bằng Bearer SHA-256 constant-time khi cấu hình token, vô hiệu hóa NDJSON thô trừ `--allow-insecure-dev` không token, ép `AOLINKS_DAEMON_TOKEN` (>= 32 ký tự) & HTTPS/loopback ở `production`, stream cap 2 MiB (`502 daemon_response_too_large`), và hỗ trợ HTTP/1.1 Keep-Alive + pool 16 worker (`http.Agent({ keepAlive: true })` phía Node).
3. **Khóa liên động `safety.door_open` ở Orchestrator & Cứng hóa WAL (`dispatcher.rs`, `wal.rs`, `manager.rs`):**
   - Đã bắt buộc `has_active_safety_interlock()` (cả `EmergencyStopped` và `safety.door_open`) ở `orchestrator.run_automotive` / `run_dag`; gỡ bỏ `close_safety_door` / `reset_estop` phần mềm khỏi driver vật lý (`Modbus`, `MQTT`, `Serial`); lọc SSRF qua `std::net::IpAddr` ở `valid_network_host`.
   - Đã hoàn thiện `wal.rs`: table-driven CRC-32, persistent `BufWriter`, kiểm tra frame `1 MiB` trước khi ghi, auto-compaction tại `25.000` bản ghi, từ chối WAL không có CRC frame, và WAL replay chỉ khôi phục profile/safety/idempotency digest `[u8; 32]` (tuyệt đối không chạy lại lệnh chấp hành).
4. **Hiệu năng Lõi Rust & Phân tích Dây chuyền (`orchestrator/mod.rs`, `lib.rs`, `wal.rs`, `aolinks-napi`):**
   - Sharded lock per-store (`RwLock` + `Arc<Mutex<DriverManager>>` + LRU eviction tối đa 512 cửa hàng sạch) thay global `Mutex` và chạy stateless routes không khóa.
   - Non-blocking `napi::Task` (`dispatchAsync`) + chọn profile `release` mặc định khi `NODE_ENV=production`.
   - Cache `OnceLock<DagSchedule>` cho dây chuyền ô tô 18 trạm, so sánh digest `u64` trực tiếp, fast-path $O(N_{\text{stations}})$ cho `ZeroDrift` sạch, bổ sung `greater_or_equal` / `less_or_equal` / `within_range` + `workflow.evaluate_device_event`, chỉ số nguyên `oeeBps` / `availabilityBps` / `qualityBps` / `bottleneckStationId` / `bottleneckShopId` / `shopMetrics`, và gộp `device.list` + JSONB projection ở `GET /devices`.
5. **Kết quả xác minh sau chỉnh sửa cuối:**
   - `cargo fmt --manifest-path AoLinks/rust/Cargo.toml --all --check` + `cargo clippy --manifest-path AoLinks/rust/Cargo.toml --all-targets -- -D warnings`: PASS (`0` warning).
   - `AoLinks/scripts/run-tests.ps1`: PASS (`21/21` Rust unit tests, build `aolinks_napi.node`, `18/18` AoLinks Node tests, report tại `AoLinks/Logs/test-runs/20261116-144723.txt`).
   - `corepack pnpm test`: PASS (`60/60` Slink + AoLinks integration tests, `0` fail, `0` skipped).
