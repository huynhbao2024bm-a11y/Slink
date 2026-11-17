# AoLinks Drivers & Hardware Interface

This directory and the corresponding Rust crate (`AoLinks/rust/crates/aolinks-drivers`) provide the standardized device driver abstraction layer for AoLinks.

All driver interfaces are pre-engineered and standardized so that when physical hardware arrives, you only need to provide the network/serial configuration or flash the target device without changing the workflow engine, Slink host, or command/query/event contracts.

---

## 1. Standard Driver Architecture

All drivers implement the unified `DeviceDriver` trait:

```rust
pub trait DeviceDriver: Send + Sync {
    fn id(&self) -> &str;
    fn protocol(&self) -> &str;
    fn status(&self) -> DriverStatus;
    fn connect(&mut self) -> Result<(), DriverError>;
    fn disconnect(&mut self) -> Result<(), DriverError>;
    fn read_tag(&self, tag: &str) -> Result<TagValue, DriverError>;
    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError>;
    fn execute_command(&mut self, command: &str, params: &Value) -> Result<Value, DriverError>;
    fn poll_events(&mut self) -> Vec<DeviceEvent>;
}
```

---

## 2. Pre-Engineered Protocols & Readiness

### A. Industrial Modbus TCP / RTU (`modbus.rs`)
* **Target Hardware:** Siemens S7-1200/1500 (via MB_SERVER), Delta DVP, Schneider Modicon, Mitsubishi FX5U, or remote I/O modules (Advantech ADAM, Moxa ioLogik).
* **Supported Tables:**
  * Coils (`0xxxx`) & Discrete Inputs (`1xxxx`): Valves, pneumatic cylinders, digital interlocks.
  * Input Registers (`3xxxx`) & Holding Registers (`4xxxx`): Analog sensors, setpoints, counters, encoders.
* **When hardware arrives:** Configure IP address, port (default `502`), Unit ID, and tag mapping definitions in `ModbusTcpConfig`.

### B. Industrial IoT MQTT (`mqtt.rs`)
* **Target Hardware:** Edge gateways (Raspberry Pi CM4, Advantech, ESP32/ESP8266), smart sensors, environmental monitors.
* **Topics:**
  * Telemetry stream: `aolinks/telemetry/<tag>`
  * Command channel: `aolinks/commands/<command>`
* **When hardware arrives:** Set MQTT Broker host, port (`1883`), client ID, QoS level (`1`), and credentials if secured.

### C. Serial RS-232 / RS-485 (`serial.rs`)
* **Target Hardware:**
  * Electronic weighing scales (CAS, Yaohua, Ohaus, Mettler Toledo continuous ASCII stream).
  * 1D/2D Barcode scanners (Zebra, Honeywell, Datalogic RS232/USB-CDC).
  * Multi-channel relay boards (Waveshare, Modbus RTU 8-channel relay).
* **When hardware arrives:** Set COM port (`COM3` on Windows, `/dev/ttyUSB0` on Linux), baud rate (`9600`/`115200`), data bits, parity, and stop bits.

### D. Digital Twin Simulator (`simulator.rs`)
* **Purpose:** Zero-hardware digital twin for continuous testing and verification.
* **Simulated Subsystems:**
  * Sorter diverter lanes 1, 2, 3
  * Conveyor belt start/stop and RPM speed
  * Electronic scale with weight stability flag
  * Barcode scanner feed
  * Hardware E-Stop and door interlock safety simulation.

### E. Industrial OPC UA TCP (`opcua.rs`), ISA-95 UNS & ISA-88 Recipes (`uns_historian.rs`, `recipes.rs`)
* **Protocol:** OPC UA Binary `HELF`/`ACKF` handshake (`opc.tcp`), NodeId allowlists (`ns=<u16>;s=<id>` / `i=<u32>`), SSRF resolved-IP checks, read-only `safety.*` protection.
* **SCADA & MES Services:** ISA-95 UNS (`DBIRTH`/`DDEATH`), Report-by-Exception (RBE) deadband Tag Historian, Store-and-Forward (SnF) outbox, ISA-18.2 Alarm lifecycle & Watchdog comm-loss sweep, and versioned ISA-88 Recipe + Lot Genealogy execution persisted in WAL.

---

## 3. Physical Device Connection & Flashing Checklist

When physical hardware is installed on-site:

1. **Verify Electrical Safety & E-Stop:** Ensure emergency stop switches, physical limit switches, and safety light curtains are wired directly to the master safety relay / PLC safety circuit.
2. **Assign Network / Serial Identifiers:** Set static IP addresses on industrial subnets (e.g., `192.168.1.x`) or confirm serial port COM names.
3. **Launch Daemon with Config:**
   ```bash
   aolinks-daemon --port 7100
   ```
4. **Inspect Status:** Check `GET /health` and `POST /api/dispatch` with query `device.list` to confirm all drivers report `connected`.
