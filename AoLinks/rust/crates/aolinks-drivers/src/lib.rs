pub mod dispatcher;
pub mod manager;
pub mod modbus;
pub mod mqtt;
pub mod serial;
pub mod simulator;
pub mod types;
pub mod wal;

pub use dispatcher::{dispatch_envelope, dispatch_registry_envelope};
pub use manager::{DriverManager, TenantDriverRegistry};
pub use modbus::{ModbusTable, ModbusTagDefinition, ModbusTcpConfig, ModbusTcpDriver};
pub use mqtt::{MqttDriver, MqttDriverConfig, valid_mqtt_topic_prefix};
pub use serial::{SerialDeviceProfile, SerialDriver, SerialPortConfig, valid_serial_port_name};
pub use simulator::DigitalTwinSimulator;
pub use types::{DeviceDriver, DeviceEvent, DriverError, DriverStatus, TagValue};
pub use wal::{IdempotencyLedger, RecordedEvent, WalRecord, WalStore, crc32_ieee, sha256_hex};

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_simulator_basic_tags_and_safety_estop() {
        let mut sim = DigitalTwinSimulator::new("sim-warehouse-01");
        assert_eq!(sim.status(), DriverStatus::Connected);

        let power = sim.read_tag("conveyor.power").unwrap();
        assert_eq!(power, TagValue::Bool(false));

        let res = sim
            .execute_command("start_conveyor", &json!({ "speed_rpm": 120 }))
            .unwrap();
        assert_eq!(res["status"], "running");
        assert_eq!(
            sim.read_tag("conveyor.power").unwrap(),
            TagValue::Bool(true)
        );
        assert_eq!(
            sim.read_tag("conveyor.speed_rpm").unwrap(),
            TagValue::Int(120)
        );

        // Direct write_tag on safety.estop_active / safety.door_open MUST be blocked (read-only)
        assert_eq!(
            sim.write_tag("safety.estop_active", &TagValue::Bool(false))
                .unwrap_err()
                .code,
            "interlock_open"
        );

        let estop_res = sim.execute_command("trip_estop", &json!({})).unwrap();
        assert_eq!(estop_res["estop_active"], true);
        assert_eq!(sim.status(), DriverStatus::EmergencyStopped);
        assert_eq!(
            sim.read_tag("conveyor.power").unwrap(),
            TagValue::Bool(false)
        );

        // connect() MUST NOT clear EmergencyStopped
        assert_eq!(sim.connect().unwrap_err().code, "emergency_stop_active");

        assert_eq!(
            sim.execute_command("start_conveyor", &json!({ "speed_rpm": 60 }))
                .unwrap_err()
                .code,
            "emergency_stop_active"
        );

        // Open safety door -> reset_estop must refuse while door is open
        sim.execute_command("open_safety_door", &json!({})).unwrap();
        assert_eq!(
            sim.execute_command("reset_estop", &json!({}))
                .unwrap_err()
                .code,
            "interlock_open"
        );
        sim.execute_command("close_safety_door", &json!({}))
            .unwrap();

        sim.execute_command("reset_estop", &json!({})).unwrap();
        assert_eq!(sim.status(), DriverStatus::Connected);

        sim.execute_command("start_conveyor", &json!({ "speed_rpm": 60 }))
            .unwrap();
        assert_eq!(
            sim.read_tag("conveyor.power").unwrap(),
            TagValue::Bool(true)
        );
    }

    #[test]
    fn test_driver_manager_routing_and_events() {
        let mut mgr = DriverManager::new();
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-01")));
        assert_eq!(mgr.list_drivers().len(), 1);
        assert_eq!(
            mgr.read_tag("sim-01", "scale.stable").unwrap(),
            TagValue::Bool(true)
        );

        let result = mgr
            .execute_command("sim-01", "divert_package", &json!({ "lane": 2 }))
            .unwrap();
        assert_eq!(result["diverted_to_lane"], 2);

        let events = mgr.poll_all_events();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, "package.diverted");
    }

    #[test]
    fn test_serial_scale_frame_parser() {
        assert_eq!(
            SerialDriver::parse_scale_ascii_frame("ST,GS,+0012.50kg"),
            Some((12500, true))
        );
        assert_eq!(
            SerialDriver::parse_scale_ascii_frame("US,GS,+0005.20kg"),
            Some((5200, false))
        );
        // Word containing "US" (STATUS) must remain stable; channel prefixes skipped; unknown units rejected
        assert_eq!(
            SerialDriver::parse_scale_ascii_frame("STATUS CH1: +12.5kg"),
            Some((12500, true))
        );
        assert_eq!(SerialDriver::parse_scale_ascii_frame("100MG"), None);
        assert_eq!(SerialDriver::parse_scale_ascii_frame("10LB"), None);
    }

    #[test]
    fn test_dispatch_envelope_device_list_and_command() {
        let mut mgr = DriverManager::new();
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-warehouse-01")));

        let query_json = json!({
            "version": 1,
            "id": "q1",
            "kind": "query",
            "name": "device.list",
            "payload": {}
        })
        .to_string();
        let parsed_list: serde_json::Value =
            serde_json::from_str(&dispatch_envelope(&mut mgr, &query_json).unwrap()).unwrap();
        let drivers = parsed_list["payload"]["drivers"].as_array().unwrap();
        assert_eq!(drivers.len(), 1);
        assert_eq!(drivers[0]["id"], "sim-warehouse-01");

        let scan_cmd = json!({
            "version": 1,
            "id": "c1",
            "kind": "command",
            "name": "device.command",
            "payload": {
                "driverId": "sim-warehouse-01",
                "command": "simulate_scan",
                "params": { "barcode": "SP-998877" }
            }
        })
        .to_string();
        let parsed_scan: serde_json::Value =
            serde_json::from_str(&dispatch_envelope(&mut mgr, &scan_cmd).unwrap()).unwrap();
        assert_eq!(parsed_scan["payload"]["status"], "scanned");
        assert_eq!(parsed_scan["events"][0]["event_type"], "barcode.scanned");
    }

    #[test]
    fn test_deterministic_btreemap_ordering_and_monotonic_event_seq() {
        let mut mgr = DriverManager::new();
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-z")));
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-a")));

        let ids: Vec<String> = mgr
            .list_drivers()
            .into_iter()
            .map(|(id, _, _, _)| id)
            .collect();
        assert_eq!(ids, vec!["sim-a", "sim-z"]);

        mgr.execute_command("sim-a", "simulate_scan", &json!({ "barcode": "A1" }))
            .unwrap();
        mgr.execute_command("sim-a", "simulate_weight", &json!({ "weight_grams": 1200 }))
            .unwrap();
        mgr.execute_command("sim-z", "divert_package", &json!({ "lane": 1 }))
            .unwrap();

        let events = mgr.poll_all_events();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].id, "sim-a-evt-000001");
        assert_eq!(events[1].id, "sim-a-evt-000002");
        assert_eq!(events[2].id, "sim-z-evt-000001");
    }

    #[test]
    fn test_dispatch_envelope_orchestrator_and_hardware_estop_interlock() {
        let mut mgr = DriverManager::new();
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-warehouse-01")));

        mgr.execute_command("sim-warehouse-01", "trip_estop", &json!({}))
            .unwrap();
        let run_req = json!({
            "version": 1,
            "id": "auto-001",
            "kind": "command",
            "name": "orchestrator.run_automotive",
            "payload": { "runs": 10, "mode": "zero_drift" }
        })
        .to_string();
        assert!(
            dispatch_envelope(&mut mgr, &run_req)
                .unwrap_err()
                .starts_with("emergency_stop_active:")
        );

        mgr.execute_command("sim-warehouse-01", "reset_estop", &json!({}))
            .unwrap();
        let run_res: serde_json::Value =
            serde_json::from_str(&dispatch_envelope(&mut mgr, &run_req).unwrap()).unwrap();
        assert_eq!(run_res["payload"]["zeroDriftVerified"], true);
    }

    #[test]
    fn test_hardware_drivers_safety_interlocks_bounds_and_integer_scale_parsing() {
        // FIPS 180-4 SHA-256 vectors
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let mut modbus = ModbusTcpDriver::new(
            "plc-press-01",
            ModbusTcpConfig {
                tags: vec![
                    ModbusTagDefinition {
                        name: "press.force_kn".to_string(),
                        table: ModbusTable::HoldingRegister,
                        address: 40001,
                        bit_offset: None,
                        scale_milli: None,
                    },
                    ModbusTagDefinition {
                        name: "press.cycle_start".to_string(),
                        table: ModbusTable::Coil,
                        address: 1,
                        bit_offset: None,
                        scale_milli: None,
                    },
                ],
                ..ModbusTcpConfig::default()
            },
        );
        assert_eq!(
            modbus
                .execute_command("write_coil", &json!({ "address": 1, "value": true }))
                .unwrap_err()
                .code,
            "driver_disconnected"
        );
        modbus.connect().unwrap();

        // Unconfigured coil address rejected
        assert_eq!(
            modbus
                .execute_command("write_coil", &json!({ "address": 999, "value": true }))
                .unwrap_err()
                .code,
            "invalid_parameter"
        );
        // Configured coil address allowed
        modbus
            .execute_command("write_coil", &json!({ "address": 1, "value": true }))
            .unwrap();
        // Negative register rejected
        assert_eq!(
            modbus
                .write_tag("press.force_kn", &TagValue::Int(-1))
                .unwrap_err()
                .code,
            "invalid_parameter"
        );
        modbus
            .write_tag("press.force_kn", &TagValue::Int(2000))
            .unwrap();

        // Disconnected E-Stop reset must preserve Disconnected status
        let mut mqtt = MqttDriver::new("mqtt-paint-01", MqttDriverConfig::default());
        mqtt.execute_command("trip_estop", &json!({})).unwrap();
        mqtt.execute_command("reset_estop", &json!({})).unwrap();
        assert_eq!(mqtt.status(), DriverStatus::Disconnected);

        // External MQTT telemetry cannot reset active E-Stop
        mqtt.connect().unwrap();
        mqtt.execute_command("trip_estop", &json!({})).unwrap();
        mqtt.handle_incoming_telemetry("aolinks/telemetry/safety.estop_active", &json!(false));
        assert_eq!(mqtt.status(), DriverStatus::EmergencyStopped);
    }

    #[test]
    fn test_multi_tenant_isolation_wal_torn_tail_recovery_and_sha256_idempotency() {
        let wal_dir = std::env::temp_dir().join("aolinks-wal-tenant-test");
        let _ = std::fs::create_dir_all(&wal_dir);
        let wal_path = wal_dir.join("journal.jsonl");
        let _ = std::fs::remove_file(&wal_path);

        {
            let mut registry = TenantDriverRegistry::new();
            registry.enable_wal(wal_path.clone()).unwrap();

            // Store A registers PLC and trips E-Stop with an Idempotency-Key
            let reg_a = json!({
                "version": 1,
                "id": "cmd-reg-a",
                "storeId": "store-aaa",
                "idempotencyKey": "idem-shared-key",
                "kind": "command",
                "name": "driver.register_profile",
                "payload": {
                    "id": "plc-stamp-01",
                    "type": "modbus_tcp",
                    "host": "10.0.10.20",
                    "port": 502,
                    "autoConnect": true
                }
            })
            .to_string();
            dispatch_registry_envelope(&mut registry, &reg_a).unwrap();

            let estop_a = json!({
                "version": 1,
                "id": "cmd-estop-a",
                "storeId": "store-aaa",
                "kind": "command",
                "name": "device.command",
                "payload": { "driverId": "plc-stamp-01", "command": "trip_estop", "params": {} }
            })
            .to_string();
            dispatch_registry_envelope(&mut registry, &estop_a).unwrap();

            // Store B is completely isolated: cannot see Store A's plc-stamp-01 or E-Stop, and can reuse idem key
            let list_b = json!({
                "version": 1,
                "id": "q-b",
                "storeId": "store-bbb",
                "kind": "query",
                "name": "device.list",
                "payload": {}
            })
            .to_string();
            let list_b_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&mut registry, &list_b).unwrap())
                    .unwrap();
            assert_eq!(
                list_b_res["payload"]["drivers"].as_array().unwrap().len(),
                1
            );
            assert_eq!(
                list_b_res["payload"]["drivers"][0]["id"],
                "sim-warehouse-01"
            );

            let cmd_b = json!({
                "version": 1,
                "id": "cmd-b",
                "storeId": "store-bbb",
                "idempotencyKey": "idem-shared-key",
                "kind": "command",
                "name": "device.command",
                "payload": {
                    "driverId": "sim-warehouse-01",
                    "command": "simulate_scan",
                    "params": { "barcode": "STORE-B-001" }
                }
            })
            .to_string();
            let b_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&mut registry, &cmd_b).unwrap())
                    .unwrap();
            assert!(b_res.get("idempotency").is_none());

            // Store B runs orchestrator even while Store A is E-Stopped
            let orch_b = json!({
                "version": 1,
                "id": "orch-b",
                "storeId": "store-bbb",
                "kind": "command",
                "name": "orchestrator.run_automotive",
                "payload": { "runs": 3, "mode": "zero_drift" }
            })
            .to_string();
            let orch_b_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&mut registry, &orch_b).unwrap())
                    .unwrap();
            assert_eq!(orch_b_res["payload"]["zeroDriftVerified"], true);

            // Store A is STILL blocked by its own E-Stop
            let orch_a = json!({
                "version": 1,
                "id": "orch-a",
                "storeId": "store-aaa",
                "kind": "command",
                "name": "orchestrator.run_automotive",
                "payload": { "runs": 3, "mode": "zero_drift" }
            })
            .to_string();
            assert!(
                dispatch_registry_envelope(&mut registry, &orch_a)
                    .unwrap_err()
                    .starts_with("emergency_stop_active:")
            );
        }

        // Simulate crash leaving a torn trailing line at EOF
        {
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new()
                .append(true)
                .open(&wal_path)
                .unwrap();
            writeln!(f, "{{\"crc32\":123,\"record\":{{\"broken_tail\":").unwrap();
        }

        let mut recovered = TenantDriverRegistry::new();
        let replayed = recovered.enable_wal(wal_path.clone()).unwrap();
        assert_eq!(replayed, 3);
        assert!(
            recovered
                .store_mut("store-aaa")
                .unwrap()
                .has_emergency_stop()
        );
        assert!(
            !recovered
                .store_mut("store-bbb")
                .unwrap()
                .has_emergency_stop()
        );

        let _ = std::fs::remove_file(&wal_path);
        let _ = std::fs::remove_dir(&wal_dir);
    }
}
