# Slink

Quản lý cửa hàng bằng điện thoại hoặc máy tính. Chủ cửa hàng theo dõi **thu chi, công nợ và tồn kho**. Nhân viên bán hàng, nhận hàng và chốt ca theo quyền được cấp.

[Tiến độ và việc cần làm](docs/DELIVERY_ROADMAP.md) · [Tài liệu](docs/README.md) · [Đóng góp](CONTRIBUTING.md) · [Báo lỗi bảo mật](SECURITY.md)

## Chạy thử trên máy

Dùng Node.js 24.22.0 và pnpm 11.25.0 theo cấu hình dự án. Trong thư mục dự án, chạy

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Mở [Slink trên máy](http://127.0.0.1:3000) và tạo cửa hàng thử. Lệnh trên chạy cả web lẫn API, lưu dữ liệu vào `.local-data/pglite`. Tệp `.env` có thể thay đổi thư mục dữ liệu, cổng và địa chỉ truy cập. Xem [thiết lập máy chủ](docs/BACKEND_SETUP.md) khi dùng PostgreSQL riêng, xác nhận email hoặc truy cập qua điện thoại.

## Tìm đúng phần cần sửa

| Công việc | Vị trí |
| --- | --- |
| Giao diện, bán hàng, kho, sổ quỹ | [client](client/), [app.js](app.js), [styles.css](styles.css), [workspace.css](workspace.css) |
| Đồng bộ, lưu tạm, quy đổi đơn vị | [client/data](client/data/) |
| Tiện ích dùng chung, thiết bị và biểu mẫu | [shared](client/shared/), [devices](client/devices/), [ui](client/ui/) |
| Danh sách tệp web và Android | [server/public-assets.js](server/public-assets.js), [đóng gói](server/asset-bundles.js) |
| Nghiệp vụ, dữ liệu, nhà cung cấp | [server](server/), [migrations](server/migrations/), [providers](server/providers/) |
| Quản trị và Android | [admin](admin/), [android](android/) |
| Kiểm thử và vận hành | [server/test](server/test/), [e2e](e2e/), [scripts](scripts/), [deploy](deploy/) |

## Kiểm tra trước khi bàn giao

- `pnpm test` chạy bộ kiểm thử tự động của dự án.
- `node e2e/merchant-acceptance.js` đối chiếu kho, thanh toán, công nợ, GHN và SIK trên cửa hàng tạm. Các nhà cung cấp được mô phỏng.
- `pnpm prod:preflight` kiểm tra tài nguyên, cấu trúc dữ liệu và các trang chính trước khi đóng gói.

Slink đang phát triển. Bản trên máy có thể đi trước bản đang chạy. Xem [kết quả nghiệm thu](docs/acceptance/MERCHANT_ACCEPTANCE_20261219.md) và [điều kiện triển khai](docs/DEPLOYMENT.md) trước khi sử dụng dữ liệu thật. Không đưa khóa, dữ liệu cửa hàng hay bản sao lưu vào Git.

[Giới thiệu sản phẩm](pitch/Slink_Pitch_Vietnamese_2026-10-20-v2.pptx) · [Quy trình làm việc nhóm](docs/operations/TEAM_OPERATIONS.md)
