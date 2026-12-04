# Ứng dụng Android Slink

## Bản cài thử 0.3.5

Ứng dụng cài được từ APK, có biểu tượng riêng và không mở một thẻ Chrome. Giao diện được đóng gói trong APK; Android WebView hiển thị giao diện đó, còn API dùng máy chủ Slink. Đây là ứng dụng hybrid, chưa phải giao diện viết lại hoàn toàn bằng thành phần Android.

Android 10 trở lên là mức tối thiểu được cấu hình. Cần Android System WebView/Chrome còn được cập nhật. Bản hiện tại dùng chữ ký debug để cài thử. Từ 0.3.1 đã có bộ tự kiểm tra và tải bản cập nhật; cần phát hành APK và thông tin phiên bản trên GitHub để sử dụng nguồn cập nhật thật. Chưa có bản trên Google Play.

### Cài trên điện thoại

1. Chép `Slink-0.3.5-preview.apk` sang điện thoại Android.
2. Mở tệp, cho phép ứng dụng đang mở tệp cài ứng dụng nếu Android yêu cầu, rồi chọn **Cài đặt**.
3. Mở **Slink**, đăng nhập khi có mạng và chờ tải dữ liệu cửa hàng trong lần đầu.
4. Sau đó có thể tiếp tục các nghiệp vụ đã hỗ trợ offline. Tài khoản, quyền truy cập, dữ liệu dùng chung và xác nhận giao dịch vẫn cần máy chủ. Đơn chưa gửi được giữ trên thiết bị cho tới khi đối soát xong.

Không xóa dữ liệu hoặc gỡ ứng dụng khi còn chứng từ chưa gửi. Bản cài thử được đặt ngoài Git tại `D:\Slink\dist\Slink-0.3.5-preview.apk`.

## Thành phần đã nối với Android

- Nút Quay lại đóng khung đang mở, giữ bước xác nhận bỏ nội dung đang nhập và trở về màn hình làm việc đã chọn.
- Lưu tệp bằng trình chọn nơi lưu của Android. Hủy không báo đã lưu. Chỉ báo thành công sau khi ghi tệp xong.
- Chia sẻ biên nhận qua trình chia sẻ của Android. Mở trình chia sẻ không được xem là đã gửi cho khách.
- Chọn ảnh/tệp, tùy chọn chụp ảnh và xin quyền camera khi cần. Nếu không cấp quyền chụp, vẫn có thể chọn ảnh có sẵn.
- Chừa chỗ cho thanh hệ thống, bàn phím và vùng khuyết màn hình.
- Giữ cookie phiên đăng nhập và dữ liệu offline trong vùng lưu trữ riêng của ứng dụng.

## Đóng gói lại

Cần Node.js theo dự án, Android SDK 35 và JDK 17 hoặc 21. Cài các thành phần SDK bằng Android Studio trước; script dùng SDK trong `%LOCALAPPDATA%/Android/Sdk` nếu chưa đặt `ANDROID_HOME`. Đặt `JAVA_HOME` nếu script không tìm được JDK phù hợp.

Từ thư mục gốc của bản mã cần đóng gói:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\android-build.ps1
```

Thư mục nhận mặc định là `dist/`. Có thể chọn nơi nhận khác bằng `-Destination 'D:\Slink\dist\Slink-0.3.5-preview.apk'`. API mặc định là `https://slink-xny3.onrender.com`; `-AppOrigin` chỉ nhận HTTPS origin, không nhận mật khẩu, đường dẫn hoặc chuỗi truy vấn. Không nhúng thông tin đăng nhập vào APK.

Gradle wrapper và phiên bản thư viện được cố định trong mã. Lần build đầu cần mạng tải dependency. `prepareWeb` chỉ sao chép danh sách tệp giao diện được phép; không đưa `.env`, dữ liệu thử, backup hoặc mã máy chủ vào APK.

## Cách phục vụ giao diện và cập nhật

`WebViewAssetLoader` phục vụ tài nguyên đã đóng gói từ đúng HTTPS origin của API. Chỉ những đường dẫn tĩnh trong danh sách cho phép mới được chặn và đọc từ APK; `/api/` tiếp tục gọi máy chủ. Không dùng `file://`, không bỏ xác minh TLS và không thêm cầu nối JavaScript cho trang bên ngoài. Mở liên kết ngoài dùng ứng dụng hệ thống.

Giao diện trong APK được cập nhật bằng bản APK mới. Từ 0.3.1, ứng dụng tự kiểm tra GitHub Releases khi mở hoặc quay lại app, tối đa một lần mỗi 6 giờ; có nút kiểm tra ngay trong Cài đặt → Dữ liệu → Phiên bản ứng dụng. App tự tải bản mới ở nền, không mở trình cài khi đang làm việc. Người dùng chọn Cài bản mới khi thuận tiện và xác nhận trong Android. Mất mạng hoặc chưa có release không chặn việc bán hàng. Render deploy riêng mã web không tạo APK mới. Các bản API tiếp theo phải giữ tương thích với bản APK đang dùng hoặc có kế hoạch nâng cấp. Trước phát hành chính thức cần tăng `versionCode`, cấu hình khóa ký phát hành do chủ dự án giữ và kiểm tra quy trình cập nhật giữ dữ liệu. Khóa ký và mật khẩu không được commit.

Từ 0.3.3, trang mở đầu có mã phiên bản APK và các tài nguyên giao diện có dấu phiên bản nội dung riêng. Nhờ vậy service worker cũ không trả lại giao diện cũ ở lần mở đầu sau khi cài bản mới. Không xóa cache nghiệp vụ, IndexedDB, cookie, giỏ nháp hoặc chứng từ đang chờ để xử lý cập nhật.

Bản 0.3.4 thêm quy đổi đơn vị nhập tùy chọn ngay trong sản phẩm; có thể bỏ qua, hoặc bật rồi tắt mà không bị ô ẩn chặn lưu. Ô tiền có dấu phân cách và nút 000; giá bán chỉ gợi ý khi ô còn trống. Các trang đã có dữ liệu được mở từ máy trước rồi cập nhật nền. Máy chủ vẫn kiểm tra quyền, xác nhận tiền/tồn và xử lý chống gửi trùng.

Bản 0.3.5 cập nhật quầy bán, kho, thu chi và đồng bộ ngầm. Khi nhập theo đơn vị bán, điền số lượng và tổng tiền của dòng. Phiếu giữ đúng số tiền đã nhập, còn giá vốn mỗi đơn vị được làm tròn đến đồng. Máy chủ cần chạy phiên bản hỗ trợ tổng tiền phiếu nhập trước khi phát hành APK.

## Bằng chứng và phần cần kiểm tra tiếp

Bằng chứng cục bộ được ghi ở `docs/DELIVERY_ROADMAP.md`. Máy giả lập không thay nghiệm thu trên điện thoại thật. Camera/ảnh, bàn phím, phóng to chữ, Android 10, chia sẻ sang ứng dụng bên thứ ba và cập nhật qua một APK ký phát hành vẫn cần ca kiểm tra riêng. In hệ thống và toàn bộ luồng nghiệp vụ chưa được nghiệm thu trong APK. iOS tiếp tục là phạm vi riêng.

Không gọi bản cài thử là bản phát hành thương mại chỉ vì build thành công.

Bản 0.3.1 đã bỏ trạng thái đồng bộ trên màn hình làm việc; xem chẩn đoán trong Cài đặt → Dữ liệu. Nhập lô/hộp/thùng chỉ xuất hiện khi máy chủ hỗ trợ. Trước khi deploy backend của đợt này, phải có backup đã xác minh và migration `20261110050914_purchase_unit_packs.sql`. Cài APK riêng không áp dụng migration hoặc nâng cấp Render.

## Phát hành để nguồn cập nhật có hiệu lực

**Chuyển khóa ký sau bản 0.10.0:** APK 0.10.0 tự tải manifest từ GitHub release `latest` và chỉ chấp nhận APK cùng chứng chỉ. Bản chuyển tiếp 0.10.1 (`3046`) phải ký bằng khóa cũ, giữ vai trò `latest`, đồng thời chuyển app sang kênh `android-current`. Chạy workflow `android-bridge-release.yml` đúng một lần sau khi nạp khóa và có người duyệt độc lập. Bản 0.10.2 trở đi ký khóa phát hành mới với lineage từ khóa cũ, dùng workflow `android-release.yml`; workflow này để release mới không thành `latest`, cập nhật manifest trong `android-current`. Không đưa release khóa mới thành `latest` khi người dùng 0.10.0 còn cần bản chuyển tiếp.

Trước khi chạy hai workflow, giữ bản sao khóa mới cùng mật khẩu ở nơi chỉ chủ dự án truy cập, cấu hình `android-signing` với bốn secret trong workflow, `ANDROID_PREVIOUS_CERT_SHA256` (khóa 0.10.0), `ANDROID_EXPECTED_CERT_SHA256` (khóa mới), `ANDROID_AUTOBUILD=true`, và người duyệt khác người chạy. Kiểm tra trên emulator đường **0.10.0 → 0.10.1 → bản khóa mới** bằng bộ cập nhật trong app, sau đó nghiệm thu riêng trên Android 10+ theo phạm vi phát hành. Mã biên dịch hoặc `adb install -r` riêng lẻ chưa chứng minh bộ tự cập nhật hoạt động.

Workflow `.github/workflows/android-release.yml` chạy thủ công từ `main`, tạo tag `android-v<version>`, ký APK, xác minh chữ ký và tạo manifest SHA-256. Job ký phải được người duyệt của môi trường `android-signing` thông qua trước khi nhận bí mật.

Trước khi dùng workflow, cấu hình bốn GitHub Actions secrets: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Khóa và mật khẩu không được đặt trong Git, đầu ra tác vụ hoặc chat. Bản 0.10.0 đã công bố dùng chứng chỉ Android Debug; khóa riêng ổn định cho các bản kế tiếp được chuyển qua lineage Android sau bản cầu nối 0.10.1.

Chỉ bật biến môi trường `ANDROID_AUTOBUILD=true` sau khi cấu hình khóa ký và người duyệt độc lập. Giữ app và dữ liệu khi cài đè; bộ cập nhật lấy bản mới từ GitHub Releases và Android tiếp tục yêu cầu người dùng đồng ý cài.

Thông tin cập nhật nằm trong `android-update.json`, gồm packageName/versionCode/versionName/url/sha256/sizeBytes. APK tên `Slink.apk`. APK trước 0.10.1 lấy manifest từ release `latest`; APK từ 0.10.1 lấy ở release `android-current`. Bộ cập nhật giới hạn kích thước 64 MiB, chỉ dùng HTTPS từ GitHub và máy chủ tải release của GitHub, kiểm tra hash, package, mã phiên bản tăng và chữ ký hoặc lịch sử đổi khóa hợp lệ trước khi cho cài. Android tiếp tục kiểm tra lúc cài đặt.

Trang web `/download/android` trỏ đến `Slink.apk` của kênh `android-current` để người cài mới nhận bản khóa mới trực tiếp. Mỗi lần phát hành, workflow cập nhật cả APK lẫn manifest của kênh và tải lại để kiểm byte. Giữ release `latest` là 0.10.1 để bản 0.10.0 còn đang cài nhận được cầu nối.

Cài đè giữ dữ liệu ứng dụng. Không gỡ app hoặc xóa dữ liệu để vượt qua lỗi chữ ký. Nếu Android chưa cho Slink quyền cài cập nhật, người dùng cấp quyền trong màn hình Android rồi quay lại bấm Cài bản mới. Các bản APK/API mới phải giữ khả năng đọc chứng từ và mã chống trùng cũ; quy trình kiểm tra trước phát hành vẫn bắt buộc.
