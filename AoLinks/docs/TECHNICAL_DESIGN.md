# Tài liệu thiết kế kỹ thuật hệ thống tự động hóa AoLinks (Technical Design Document)

> **Mã tài liệu:** `AOLINKS-TDD-001`  
> **Phiên bản:** `1.0.0`  
> **Phạm vi quản lý:** `AoLinks/` (Hệ thống con tự động hóa của Slink)  
> **Tiêu chuẩn tuân thủ:** [`AGENTS.md`](../AGENTS.md), [`GEMINI.md`](../GEMINI.md), [`ARCHITECTURE.md`](ARCHITECTURE.md), ISA-95 (PISA-95), OMAC PackML / IEC 61508.

---

## 1. Nghiên cứu thực tế các hệ thống tự động hóa công nghiệp & kho vận

Để thiết kế AoLinks vận hành bền bỉ, an toàn và chuẩn xác trong môi trường bán lẻ - kho vận (Micro-fulfillment, Hub phân loại, Kho hàng cửa hàng, Thiết bị tự động), chúng tôi tiến hành đối chiếu và kế thừa các chuẩn mực công nghiệp thực tế:

### 1.1. Mô hình phân tầng ISA-95 (PISA-95)
Trong tự động hóa doanh nghiệp và sản xuất, ISA-95 định nghĩa 5 tầng phân cấp rành mạch:
* **Level 4 - Business Planning & Logistics (ERP / Retail Core):** Quản lý đơn hàng, bán lẻ, khách nợ, tồn kho kế toán, tiền tệ VND. **`SLINK` đóng vai trò Level 4**.
* **Level 3 - Manufacturing / Warehouse Operations (MES / WMS / WCS):** Điều phối quy trình tác nghiệp, lập lịch thực thi, chuyển đổi đơn hàng thương mại thành các lệnh phân phối vật lý, quản lý trạng thái máy và hàng đợi. **`AOLINKS` đóng vai trò Level 3 (Warehouse Control System - WCS)**.
* **Level 2 - Supervisory Control & SCADA:** Giám sát trực quan thời gian thực, đọc ghi tag thiết bị, cảnh báo lỗi (Alarm).
* **Level 1 - Direct Control (PLC / PAC / Controllers):** Điều khiển thời gian thực cứng (Siemens S7, Delta DVP, Beckhoff TwinCAT, vi điều khiển công nghiệp). Vòng quét (scan cycle) 1ms - 50ms.
* **Level 0 - Field Devices & Actuators:** Động cơ băng chuyền, xi lanh khí nén, cân điện tử, mắt đọc quang điện, máy quét barcode, nút nhấn dừng khẩn cấp (E-Stop).

```text
┌────────────────────────────────────────────────────────┐
│  Level 4: SLINK (Master ERP/POS)                       │
│  - Quản lý bán hàng, doanh thu, đơn hàng, khách nợ     │
└───────────────────────────┬────────────────────────────┘
                            │ Hợp đồng Envelope (Command/Query/Event)
                            ▼
┌────────────────────────────────────────────────────────┐
│  Level 3 & 2: AOLINKS (Automation Engine & WCS)        │
│  - DAG Workflow Engine, State Machine, Driver Pool     │
│  - Tách rời hoàn toàn khỏi bảng kế toán/tiền bạc Slink │
└───────────────────────────┬────────────────────────────┘
                            │ Modbus TCP / MQTT / Serial RS485
                            ▼
┌────────────────────────────────────────────────────────┐
│  Level 1 & 0: THIẾT BỊ VẬT LÝ & PLC                    │
│  - PLC Siemens/Delta, Cân điện tử, Barcode Scanner     │
│  - Băng chuyền, Xi lanh gạt, Mạch dừng khẩn cấp E-Stop │
└────────────────────────────────────────────────────────┘
```

### 1.2. Khảo sát các hệ thống WCS/IoT hàng đầu
* **Dematic / Swisslog WCS:** Không bao giờ cho phép phần mềm WMS trên đám mây gửi trực tiếp xung kích hoạt xi lanh. WMS chỉ gửi: *"Kiện hàng #X cần sang Lane 2"*. WCS kết hợp cảm biến đọc barcode tại đầu trạm và ra lệnh cho PLC ở thời điểm thích hợp.
* **OMAC PackML (Packaging Machine Language / ISA-TR88):** Chuẩn hóa máy theo máy trạng thái hữu hạn (`State Machine`): `IDLE` -> `STARTING` -> `EXECUTE` -> `COMPLETING` -> `COMPLETE`, kết hợp trạng thái dừng an toàn `STOPPING` / `STOPPED` và sự cố `ABORTING` / `ABORTED` (E-Stop).
* **Ignition SCADA / Kepware:** Chuẩn hóa toàn bộ thiết bị phần cứng thành khái niệm **Tag** (Name, Data Type, Read/Write Permission, Quality). Mọi tầng trên chỉ giao tiếp với Tag, không giao tiếp với mã lệnh thanh ghi thô.

---

## 2. AoLinks làm gì và như thế nào?

### 2.1. AoLinks làm gì? (Functional Responsibilities)
1. **Tiếp nhận ý định tự động hóa từ Slink:** Nhận các sự kiện từ Slink (như `order.created`, `package.ready_to_sort`, `inventory.weigh_requested`).
2. **Thẩm định & Điều phối quy trình (Workflow Execution):**
   - Đánh giá các điều kiện (Conditions) trên luồng dữ liệu (ví dụ: `totalVnd > 500000`, `weight > 5000g`).
   - Chạy ở chế độ `dry_run` để kiểm tra trước (simulation) hoặc `live_run` để kích hoạt thiết bị.
3. **Quản lý thiết bị & Giao thức (Driver Management):**
   - Giữ kết nối ổn định tới PLC (Modbus TCP), Cảm biến (MQTT IIoT), Cân điện tử & Đầu đọc mã vạch (Serial RS-232/485).
   - Giả lập thiết bị hoàn chỉnh thông qua Digital Twin khi chưa có phần cứng vật lý.
4. **Bảo vệ an toàn (Safety Interlock Enforcement):**
   - Từ chối ngay lập tức mọi lệnh kích hoạt chuyển động cơ khí nếu phần cứng báo cờ `safety.estop_active` hoặc cửa an toàn bị mở.
5. **Đồng bộ trạng thái ngược lên Slink:**
   - Khi có kiện hàng được cân xong, quét mã vạch thành công, hoặc phân loại xong, AoLinks phát sinh sự kiện tương ứng (`package.diverted`, `scale.weight_updated`) gửi ngược về Slink để cập nhật UI/PWA.

### 2.2. AoLinks không làm gì? (Strict Non-Goals)
* **Không quản lý tiền tệ:** Tuyệt đối không can thiệp, tính toán, hay sửa đổi số dư tài khoản, doanh thu VND, nợ khách hàng trong các bảng bán hàng của Slink.
* **Không làm mạch dừng khẩn cấp bằng phần mềm:** Không bao giờ dùng mã nguồn Rust/Node để thay thế nút ấn dừng khẩn cấp cơ khí (E-Stop) hay rơ-le an toàn (Safety Relay) của nhà xưởng.
* **Không can thiệp bảng dữ liệu gốc của Slink:** Chỉ sở hữu các bảng `automation_*`.

---

## 3. Kiến trúc kỹ thuật chi tiết của AoLinks

### 3.1. Cấu trúc Multi-Crate Workspace (`AoLinks/rust/`)

```text
AoLinks/rust/crates/
├── aolinks-core/          # [Tầng Lõi Thuần Túy]
│   ├── Workflow DAG & Rule Evaluator
│   ├── Hợp đồng Envelope v1 (Command / Query / Event)
│   └── Hoàn toàn không phụ thuộc I/O, Node.js hay Database
│
├── aolinks-drivers/       # [Tầng Thiết Bị & Giao Thức]
│   ├── types.rs           # Trait DeviceDriver, TagValue, DriverStatus, DriverError, DeviceEvent
│   ├── manager.rs         # DriverManager: Thread-safe Registry, Tag Routing & Event Polling
│   ├── simulator.rs       # Digital Twin Simulator (Băng chuyền, Cân, Barcode, E-Stop ảo)
│   ├── modbus.rs          # Driver Modbus TCP/RTU (Coils, Discrete Inputs, Holding/Input Registers)
│   ├── mqtt.rs            # Driver Industrial IoT MQTT (Telemetry pub/sub, command topics)
│   └── serial.rs          # Driver Serial RS-232/485 (Continuous scale parsing, barcode scan)
│
├── aolinks-daemon/        # [Tiến trình độc lập - Standalone Process]
│   └── src/main.rs        # HTTP & TCP socket server (cổng 7100), chạy nền độc lập với Slink
│
└── aolinks-napi/          # [Binding Node-API mỏng]
    └── src/lib.rs         # Cầu nối in-process cho Slink Fastify khi chạy chế độ dev/test
```

---

## 4. Đặc tả hợp đồng đồng bộ (Envelope Contract v1)

Mọi giao tiếp giữa Slink, AoLinks Daemon và các thành phần đều sử dụng định dạng JSON Envelope chuẩn hóa:

### 4.1. Cấu trúc phong bì chuẩn
```json
{
  "version": 1,
  "id": "req-98765-uuid",
  "kind": "command | query | result | event",
  "name": "tên_hành_động",
  "payload": {},
  "events": []
}
```

### 4.2. Danh mục Command / Query tiêu biểu

#### A. Slink ra lệnh thực thi phân loại hàng (Dispatch Command)
* **Gửi từ Slink ➔ AoLinks:**
```json
{
  "version": 1,
  "id": "cmd-sort-101",
  "kind": "command",
  "name": "device.command",
  "payload": {
    "driverId": "sim-warehouse-01",
    "command": "divert_package",
    "params": {
      "lane": 2,
      "orderId": "DH-20261113-001"
    }
  }
}
```
* **AoLinks phản hồi ➔ Slink:**
```json
{
  "version": 1,
  "id": "cmd-sort-101",
  "kind": "result",
  "name": "device.command.result",
  "payload": {
    "diverted_to_lane": 2,
    "status": "actuated"
  },
  "events": [
    {
      "id": "evt-sort-101",
      "device_id": "sim-warehouse-01",
      "event_type": "package.diverted",
      "tag": "sorter.lane_2",
      "value": { "type": "Bool", "value": true },
      "payload": { "lane": 2, "diverted": true },
      "timestamp_ms": 1794567890123
    }
  ]
}
```

#### B. Slink đọc trọng lượng cân điện tử (Query Scale Weight)
* **Gửi từ Slink ➔ AoLinks:**
```json
{
  "version": 1,
  "id": "qry-scale-001",
  "kind": "query",
  "name": "device.read_tag",
  "payload": {
    "driverId": "sim-warehouse-01",
    "tag": "scale.weight_grams"
  }
}
```
* **AoLinks phản hồi:**
```json
{
  "version": 1,
  "id": "qry-scale-001",
  "kind": "result",
  "name": "device.read_tag.result",
  "payload": {
    "driverId": "sim-warehouse-01",
    "tag": "scale.weight_grams",
    "value": { "type": "Int", "value": 1250 }
  },
  "events": []
}
```

---

## 5. Máy trạng thái thiết bị (PackML-aligned State Machine)

Mọi thiết bị được quản lý qua máy trạng thái đồng nhất:

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: connect()
    Connecting --> Connected: Khởi tạo hoàn tất
    Connecting --> Error: Sai IP / Timeout
    
    state Connected {
        [*] --> Idle
        Idle --> Running: Command / Start
        Running --> Completed: Kết thúc chu kỳ
        Completed --> Idle
        Running --> Paused: Pause
        Paused --> Running: Resume
    }
    
    Connected --> EmergencyStopped: E-Stop / Mở cửa an toàn
    EmergencyStopped --> Connected: Reset E-Stop cơ khí & lệnh reset
    Connected --> Disconnected: disconnect()
    Error --> Disconnected
```

---

## 6. Chiến lược vận hành kép (Dual-Runtime Strategy)

Nhằm tối ưu cho cả phát triển (developer experience) và môi trường sản xuất (industrial reliability):

| Tiêu chí | Chế độ 1: In-Process (N-API) | Chế độ 2: Standalone Daemon (Production) |
| :--- | :--- | :--- |
| **Mục đích sử dụng** | Dev máy cá nhân, CI test, demo nhanh | Triển khai nhà kho, Mini-hub, Gateway công nghiệp |
| **Tiến trình** | Nằm chung trong tiến trình Node.js Fastify | Chạy riêng rẽ thành binary `aolinks-daemon` (Port 7100) |
| **Giao thức kết nối** | N-API binding gọi C-ABI trực tiếp | HTTP JSON / Unix Domain Socket / IPC Pipe |
| **Khả năng chịu lỗi** | Lỗi Rust nghiêm trọng có thể kéo sập Node | Lỗi hoặc khởi động lại Slink không ảnh hưởng mạch điều khiển PLC |
| **Cấu hình kích hoạt** | Mặc định khi chạy `pnpm dev` | Đặt biến môi trường `AOLINKS_DAEMON_URL=http://127.0.0.1:7100` |

---

## 7. Quy trình chuẩn bị khi đưa thiết bị vật lý vào vận hành

Khi thiết bị phần cứng thật (PLC Siemens, Delta, Cân CAS, Đầu quét Zebra) được chuyển tới:

1. **Bước 1 - Đấu nối cơ điện & Mạch an toàn:**
   - Lắp đặt nút ấn Dừng khẩn cấp (E-Stop) vào cuộn hút của Rơ-le an toàn (Safety Relay). Mạch này trực tiếp cắt nguồn động lực của biến tần/khởi động từ băng chuyền.
   - Nối tiếp điểm phụ của rơ-le an toàn vào đầu vào số (Digital Input) của PLC để PLC báo trạng thái `safety.estop_active` lên AoLinks.
2. **Bước 2 - Đặt cấu hình mạng & cổng truyền thông:**
   - PLC: Đặt địa chỉ IP tĩnh (ví dụ: `192.168.1.100`), mở cổng Modbus TCP `502`.
   - Cân điện tử / Barcode: Nối qua RS-232/USB-Serial, xác định cổng `COMx` (hoặc `/dev/ttyUSB0`), baud rate (`9600` hoặc `115200`).
3. **Bước 3 - Khai báo cấu hình Driver trong AoLinks:**
   - Mở file cấu hình driver hoặc gọi lệnh đăng ký driver tương ứng trong `DriverManager` (sử dụng các struct đã chuẩn hóa sẵn `ModbusTcpConfig`, `SerialPortConfig`, `MqttDriverConfig`).
4. **Bước 4 - Kiểm thử bằng Digital Twin trước khi đóng điện:**
   - Chạy toàn bộ luồng đơn hàng với `DigitalTwinSimulator` để đảm bảo logic phân loại chính xác 100%.
   - Chuyển `driverId` từ `sim-warehouse-01` sang driver vật lý thực tế và tiến hành chạy nghiệm thu thực địa.

---

## 8. Kết luận & Tiêu chuẩn nghiệm thu

Tài liệu thiết kế kỹ thuật này xác lập chuẩn mực bất biến cho `AoLinks`:
* **Độc lập tiến trình & giao thức.**
* **Đồng bộ hai chiều với Slink nhưng tách biệt hoàn toàn bảng dữ liệu bán hàng.**
* **An toàn phần cứng luôn là ưu tiên cao nhất.**
* **Sẵn sàng 100% mã nguồn để khi cắm thiết bị thật chỉ cần cấu hình địa chỉ mà không phải viết lại core.**
