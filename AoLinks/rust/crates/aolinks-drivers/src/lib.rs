pub mod dispatcher;
pub mod manager;
pub mod modbus;
pub mod mqtt;
pub mod opcua;
pub mod recipes;
pub mod rules;
pub mod serial;
pub mod simulator;
pub mod types;
pub mod uns_historian;
pub mod wal;

pub use dispatcher::{dispatch_envelope, dispatch_registry_envelope};
pub use manager::{DriverManager, TenantDriverRegistry};
pub use modbus::{
    ModbusTable, ModbusTagDefinition, ModbusTcpConfig, ModbusTcpDriver, ModbusTransportMode,
};
pub use mqtt::{
    MqttDriver, MqttDriverConfig, MqttTransportMode, build_mqtt_connect_packet,
    build_mqtt_publish_packet, parse_mqtt_connack, valid_mqtt_topic_prefix,
};
pub use opcua::{
    OpcUaConfig, OpcUaDriver, OpcUaNodeDefinition, OpcUaSecurityPolicy, OpcUaTransportMode,
    build_opcua_hello_frame, parse_opcua_ack_frame, valid_opcua_node_id,
};
pub use recipes::{LotGenealogyRecord, ProductionRecipe, RecipeRegistry, RecipeSetpoint};
pub use rules::{AutomationRule, RuleRegistry};
pub use serial::{SerialDeviceProfile, SerialDriver, SerialPortConfig, valid_serial_port_name};
pub use simulator::DigitalTwinSimulator;
pub use types::{DeviceDriver, DeviceEvent, DriverError, DriverStatus, TagValue};
pub use uns_historian::{
    AlarmPriority, AlarmState, HistorianSample, TelemetryPlatform, UnsNodeBinding,
};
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

        // Physical drivers reject software reset_estop / close_safety_door
        modbus.execute_command("trip_estop", &json!({})).unwrap();
        assert_eq!(
            modbus
                .execute_command("reset_estop", &json!({}))
                .unwrap_err()
                .code,
            "interlock_open"
        );
        assert_eq!(
            modbus
                .execute_command("close_safety_door", &json!({}))
                .unwrap_err()
                .code,
            "interlock_open"
        );

        let mut mqtt = MqttDriver::new("mqtt-paint-01", MqttDriverConfig::default());
        mqtt.execute_command("trip_estop", &json!({})).unwrap();
        assert_eq!(
            mqtt.execute_command("reset_estop", &json!({}))
                .unwrap_err()
                .code,
            "interlock_open"
        );
        assert_eq!(
            mqtt.execute_command("close_safety_door", &json!({}))
                .unwrap_err()
                .code,
            "interlock_open"
        );
        assert_eq!(mqtt.status(), DriverStatus::EmergencyStopped);

        let mut serial = SerialDriver::new("serial-scale-01", SerialPortConfig::default());
        serial.execute_command("trip_estop", &json!({})).unwrap();
        assert_eq!(
            serial
                .execute_command("reset_estop", &json!({}))
                .unwrap_err()
                .code,
            "interlock_open"
        );

        // External MQTT telemetry cannot reset active E-Stop
        let mut mqtt_tel = MqttDriver::new("mqtt-paint-02", MqttDriverConfig::default());
        mqtt_tel.connect().unwrap();
        mqtt_tel.execute_command("trip_estop", &json!({})).unwrap();
        mqtt_tel.handle_incoming_telemetry("aolinks/telemetry/safety.estop_active", &json!(false));
        assert_eq!(mqtt_tel.status(), DriverStatus::EmergencyStopped);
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
            dispatch_registry_envelope(&registry, &reg_a).unwrap();

            let estop_a = json!({
                "version": 1,
                "id": "cmd-estop-a",
                "storeId": "store-aaa",
                "kind": "command",
                "name": "device.command",
                "payload": { "driverId": "plc-stamp-01", "command": "trip_estop", "params": {} }
            })
            .to_string();
            dispatch_registry_envelope(&registry, &estop_a).unwrap();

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
                serde_json::from_str(&dispatch_registry_envelope(&registry, &list_b).unwrap())
                    .unwrap();
            assert_eq!(
                list_b_res["payload"]["drivers"].as_array().unwrap().len(),
                1
            );
            assert_eq!(list_b_res["payload"]["engine"]["status"], "ready");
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
                serde_json::from_str(&dispatch_registry_envelope(&registry, &cmd_b).unwrap())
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
                serde_json::from_str(&dispatch_registry_envelope(&registry, &orch_b).unwrap())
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
                dispatch_registry_envelope(&registry, &orch_a)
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
        assert_eq!(
            recovered
                .check_store_interlock("store-aaa")
                .unwrap()
                .unwrap()
                .code,
            "emergency_stop_active"
        );
        assert!(
            recovered
                .check_store_interlock("store-bbb")
                .unwrap()
                .is_none()
        );

        let _ = std::fs::remove_file(&wal_path);
        let _ = std::fs::remove_dir(&wal_dir);
    }

    #[test]
    fn test_safety_door_interlock_ssrf_guards_wal_safety_and_lru_eviction() {
        // 1. SSRF host validation
        assert!(manager::valid_network_host("10.0.10.20"));
        assert!(manager::valid_network_host("192.168.10.5"));
        assert!(manager::valid_network_host("plc-line-1.factory.lan"));
        assert!(!manager::valid_network_host("127.0.0.1"));
        assert!(!manager::valid_network_host("169.254.170.2"));
        assert!(!manager::valid_network_host("0.0.0.0"));
        assert!(!manager::valid_network_host("2130706433"));
        assert!(!manager::valid_network_host("localhost"));
        assert!(!manager::valid_network_host("::1"));
        assert!(!manager::valid_network_host("metadata.google.internal"));

        // 2. Safety door open blocks orchestrator runs with interlock_open
        let registry = TenantDriverRegistry::new();
        let open_door = json!({
            "version": 1,
            "id": "door-open-1",
            "storeId": "store-door",
            "kind": "command",
            "name": "device.command",
            "payload": { "driverId": "sim-warehouse-01", "command": "open_safety_door", "params": {} }
        })
        .to_string();
        dispatch_registry_envelope(&registry, &open_door).unwrap();

        let orch_req = json!({
            "version": 1,
            "id": "orch-door-1",
            "storeId": "store-door",
            "kind": "command",
            "name": "orchestrator.run_automotive",
            "payload": { "runs": 1, "mode": "zero_drift" }
        })
        .to_string();
        assert!(
            dispatch_registry_envelope(&registry, &orch_req)
                .unwrap_err()
                .starts_with("interlock_open:")
        );

        // 3. Unframed legacy WAL entry (no CRC) must be rejected; imperative actuator skipped on replay
        let wal_dir = std::env::temp_dir().join("aolinks-wal-safety-test");
        let _ = std::fs::create_dir_all(&wal_dir);
        let unframed_path = wal_dir.join("unframed.jsonl");
        std::fs::write(&unframed_path, "{\"seq\":1,\"storeId\":\"s1\",\"kind\":\"command\",\"name\":\"device.command\",\"payload\":{}}\n{\"seq\":2}\n").unwrap();
        let mut reg_unframed = TenantDriverRegistry::new();
        assert!(
            reg_unframed
                .enable_wal(unframed_path.clone())
                .unwrap_err()
                .starts_with("wal_corrupt:")
        );

        let safe_wal_path = wal_dir.join("safe-replay.jsonl");
        let _ = std::fs::remove_file(&safe_wal_path);
        {
            let mut reg = TenantDriverRegistry::new();
            reg.enable_wal(safe_wal_path.clone()).unwrap();
            let start_cmd = json!({
                "version": 1,
                "id": "cmd-start",
                "storeId": "store-replay",
                "idempotencyKey": "idem-start-1",
                "kind": "command",
                "name": "device.command",
                "payload": {
                    "driverId": "sim-warehouse-01",
                    "command": "start_conveyor",
                    "params": { "speed_rpm": 120 }
                }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &start_cmd).unwrap();
        }
        let mut replayed_reg = TenantDriverRegistry::new();
        let n = replayed_reg.enable_wal(safe_wal_path.clone()).unwrap();
        assert_eq!(n, 1);
        // Conveyor power remains OFF after restart (imperative start_conveyor was NOT re-executed)
        let read_power = json!({
            "version": 1,
            "id": "q-power",
            "storeId": "store-replay",
            "kind": "query",
            "name": "device.read_tag",
            "payload": { "driverId": "sim-warehouse-01", "tag": "conveyor.power" }
        })
        .to_string();
        let power_res: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&replayed_reg, &read_power).unwrap())
                .unwrap();
        assert_eq!(power_res["payload"]["value"]["value"], false);

        // 4. LRU eviction protects store with active interlock & evicts oldest clean store
        let lru_reg = TenantDriverRegistry::with_max_stores(2);
        let door_s1 = json!({
            "version": 1, "id": "s1-door", "storeId": "s1",
            "kind": "command", "name": "device.command",
            "payload": { "driverId": "sim-warehouse-01", "command": "open_safety_door", "params": {} }
        }).to_string();
        dispatch_registry_envelope(&lru_reg, &door_s1).unwrap();
        let q_s2 = json!({
            "version": 1, "id": "s2-q", "storeId": "s2",
            "kind": "query", "name": "device.list", "payload": {}
        })
        .to_string();
        dispatch_registry_envelope(&lru_reg, &q_s2).unwrap();
        let q_s3 = json!({
            "version": 1, "id": "s3-q", "storeId": "s3",
            "kind": "query", "name": "device.list", "payload": {}
        })
        .to_string();
        dispatch_registry_envelope(&lru_reg, &q_s3).unwrap();
        assert_eq!(lru_reg.store_count(), 2);
        assert!(lru_reg.check_store_interlock("s1").unwrap().is_some());

        let _ = std::fs::remove_file(&unframed_path);
        let _ = std::fs::remove_file(&safe_wal_path);
        let _ = std::fs::remove_dir(&wal_dir);
    }

    #[test]
    fn test_live_modbus_mbap_mqtt_codecs_serial_ingest_and_rule_reactor() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::thread;

        // 1. Live Modbus TCP MBAP server loopback test (connect + 0x05 write_coil + 0x03 poll_holding_registers + 0x85 exception)
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server_handle = thread::spawn(move || {
            for idx in 0..4 {
                let (mut sock, _) = listener.accept().unwrap();
                if idx == 0 {
                    // Initial connect() TCP probe closes immediately
                    continue;
                }
                let mut hdr = [0_u8; 7];
                sock.read_exact(&mut hdr).unwrap();
                let mbap_len = u16::from_be_bytes([hdr[4], hdr[5]]) as usize;
                let mut pdu = vec![0_u8; mbap_len - 1];
                sock.read_exact(&mut pdu).unwrap();
                let resp_pdu: Vec<u8> = match (idx, pdu[0]) {
                    (1, 0x05) => pdu.clone(), // Echo 0x05 Write Single Coil
                    (2, 0x03) => vec![0x03, 0x04, 0x04, 0xD2, 0x00, 0x2A], // 2 regs: 1234, 42
                    (_, fn_code) => vec![fn_code | 0x80, 0x02], // Illegal Data Address exception
                };
                let resp_frame = ModbusTcpDriver::build_mbap_frame(
                    u16::from_be_bytes([hdr[0], hdr[1]]),
                    hdr[6],
                    &resp_pdu,
                )
                .unwrap();
                sock.write_all(&resp_frame).unwrap();
            }
        });

        let mut modbus_live = ModbusTcpDriver::new(
            "plc-live-01",
            ModbusTcpConfig {
                host: "127.0.0.1".to_string(),
                port,
                unit_id: 1,
                timeout_ms: 1500,
                transport_mode: ModbusTransportMode::TcpLive,
                allow_loopback: true,
                tags: vec![
                    ModbusTagDefinition {
                        name: "valve.open".to_string(),
                        table: ModbusTable::Coil,
                        address: 10,
                        bit_offset: None,
                        scale_milli: None,
                    },
                    ModbusTagDefinition {
                        name: "oven.temp_c".to_string(),
                        table: ModbusTable::HoldingRegister,
                        address: 100,
                        bit_offset: None,
                        scale_milli: None,
                    },
                ],
            },
        );
        // Polling while disconnected must fail cleanly before connect()
        assert_eq!(
            modbus_live
                .execute_command(
                    "poll_holding_registers",
                    &json!({ "address": 100, "quantity": 1 }),
                )
                .unwrap_err()
                .code,
            "driver_disconnected"
        );
        modbus_live.connect().unwrap();
        let coil_res = modbus_live
            .execute_command("write_coil", &json!({ "address": 10, "value": true }))
            .unwrap();
        assert_eq!(coil_res["written"], true);

        let poll_res = modbus_live
            .execute_command(
                "poll_holding_registers",
                &json!({ "address": 100, "quantity": 2 }),
            )
            .unwrap();
        assert_eq!(poll_res["registers"], json!([1234, 42]));
        assert_eq!(
            modbus_live.read_tag("oven.temp_c").unwrap(),
            TagValue::Int(1234)
        );

        let exc_err = modbus_live
            .execute_command("write_register", &json!({ "address": 100, "value": 99 }))
            .unwrap_err();
        assert_eq!(exc_err.code, "connection_failed");
        assert!(exc_err.message.contains("0x02"));
        server_handle.join().unwrap();

        // 2. MQTT v3.1.1 CONNECT / PUBLISH codec + TcpLive broker handshake
        let conn_pkt = build_mqtt_connect_packet("edge-01", 60).unwrap();
        assert_eq!(conn_pkt[0], 0x10);
        let pub_pkt =
            build_mqtt_publish_packet("aolinks/commands/sort", b"{\"lane\":1}", 1, 7).unwrap();
        assert_eq!(pub_pkt[0], 0x32);
        assert!(parse_mqtt_connack(&[0x20, 0x02, 0x00, 0x00]).is_ok());
        assert!(parse_mqtt_connack(&[0x20, 0x02, 0x00, 0x05]).is_err());

        // 3. Autonomous RuleReactor + Safety Interlock blocking + Serial ingest_frame + WAL persistence
        let wal_dir = std::env::temp_dir().join("aolinks-rule-reactor-test");
        let _ = std::fs::create_dir_all(&wal_dir);
        let wal_path = wal_dir.join("rules.jsonl");
        let _ = std::fs::remove_file(&wal_path);

        {
            let mut reg = TenantDriverRegistry::new();
            reg.enable_wal(wal_path.clone()).unwrap();

            let reg_scale = json!({
                "version": 1, "id": "reg-scale", "storeId": "factory-1",
                "kind": "command", "name": "driver.register_profile",
                "payload": {
                    "id": "scale-line-1",
                    "type": "serial",
                    "portName": "COM3",
                    "baudRate": 9600,
                    "profile": "electronic_scale",
                    "autoConnect": true
                }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &reg_scale).unwrap();

            // Rule rejecting reset_estop as targetCommand must fail with interlock_open
            let unsafe_rule = json!({
                "version": 1, "id": "bad-rule", "storeId": "factory-1",
                "kind": "command", "name": "rule.upsert",
                "payload": {
                    "id": "never-reset-estop",
                    "name": "Bad rule",
                    "eventType": "scale.weight_measured",
                    "conditions": [],
                    "autoActuate": true,
                    "targetDriverId": "sim-warehouse-01",
                    "targetCommand": "reset_estop"
                }
            })
            .to_string();
            assert!(
                dispatch_registry_envelope(&reg, &unsafe_rule)
                    .unwrap_err()
                    .starts_with("interlock_open:")
            );

            // Register heavy parcel diversion rule (1000..=5000g -> lane 2)
            let upsert_rule = json!({
                "version": 1, "id": "rule-1", "storeId": "factory-1",
                "kind": "command", "name": "rule.upsert",
                "payload": {
                    "id": "heavy-parcel-lane-2",
                    "name": "Phân làn kiện 1-5kg",
                    "eventType": "scale.weight_measured",
                    "conditions": [
                        { "path": "data.weight_grams", "operator": "within_range", "value": { "min": 1000, "max": 5000 } },
                        { "path": "data.stable", "operator": "equals", "value": true }
                    ],
                    "autoActuate": true,
                    "targetDriverId": "sim-warehouse-01",
                    "targetCommand": "divert_package",
                    "targetParams": { "lane": 2 }
                }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &upsert_rule).unwrap();

            // While E-Stop is active on simulator, scale weight triggers rule.matched + rule.actuation_blocked (NO movement)
            let trip = json!({
                "version": 1, "id": "t-1", "storeId": "factory-1",
                "kind": "command", "name": "device.command",
                "payload": { "driverId": "sim-warehouse-01", "command": "trip_estop", "params": {} }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &trip).unwrap();

            let ingest_blocked = json!({
                "version": 1, "id": "ing-1", "storeId": "factory-1",
                "kind": "command", "name": "device.command",
                "payload": { "driverId": "scale-line-1", "command": "ingest_frame", "params": { "frame": "ST,GS,+002.45kg" } }
            })
            .to_string();
            let blocked_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &ingest_blocked).unwrap())
                    .unwrap();
            let ev_types_blocked: Vec<&str> = blocked_res["events"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|e| e["event_type"].as_str())
                .collect();
            assert!(ev_types_blocked.contains(&"scale.weight_measured"));
            assert!(ev_types_blocked.contains(&"rule.matched"));
            assert!(ev_types_blocked.contains(&"rule.actuation_blocked"));
            assert!(!ev_types_blocked.contains(&"package.diverted"));

            // Reset E-Stop -> next weight frame automatically actuates divert_package lane 2
            let reset = json!({
                "version": 1, "id": "r-1", "storeId": "factory-1",
                "kind": "command", "name": "device.command",
                "payload": { "driverId": "sim-warehouse-01", "command": "reset_estop", "params": {} }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &reset).unwrap();

            let ingest_ok = json!({
                "version": 1, "id": "ing-2", "storeId": "factory-1",
                "kind": "command", "name": "device.command",
                "payload": { "driverId": "scale-line-1", "command": "ingest_frame", "params": { "frame": "ST,GS,+002.50kg" } }
            })
            .to_string();
            let ok_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &ingest_ok).unwrap())
                    .unwrap();
            let ev_types_ok: Vec<&str> = ok_res["events"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|e| e["event_type"].as_str())
                .collect();
            assert!(ev_types_ok.contains(&"rule.actuated"));
            assert!(ev_types_ok.contains(&"package.diverted"));
        }

        // Verify rule survives WAL restart cleanly
        let mut recovered = TenantDriverRegistry::new();
        recovered.enable_wal(wal_path.clone()).unwrap();
        let list_rules = json!({
            "version": 1, "id": "rl-1", "storeId": "factory-1",
            "kind": "query", "name": "rule.list", "payload": {}
        })
        .to_string();
        let rules_res: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &list_rules).unwrap())
                .unwrap();
        assert_eq!(rules_res["payload"]["count"], 1);
        assert_eq!(
            rules_res["payload"]["rules"][0]["id"],
            "heavy-parcel-lane-2"
        );

        // 4. Regression checks from Argon adversarial audit:
        // - Numeric prefix before "GS" does not false-match 'G' unit
        assert_eq!(
            SerialDriver::parse_scale_ascii_frame("01 GS +003.80kg"),
            Some((3800, true))
        );
        // - Omitted host/brokerHost defaults must NOT silently connect to 127.0.0.1 SSRF
        let omitted_host_modbus = json!({
            "version": 1, "id": "ssrf-mod", "storeId": "sec-store",
            "kind": "command", "name": "driver.register_profile",
            "payload": { "id": "plc-omit", "type": "modbus_tcp", "transportMode": "tcp_live", "port": 7100 }
        })
        .to_string();
        assert!(
            dispatch_registry_envelope(&recovered, &omitted_host_modbus)
                .unwrap_err()
                .starts_with("invalid_parameter:")
        );
        // - Custom Modbus tag definition cannot alias safety.door_open
        let bad_safety_tag = json!({
            "version": 1, "id": "mod-safety-tag", "storeId": "sec-store",
            "kind": "command", "name": "driver.register_profile",
            "payload": {
                "id": "plc-bad-tag",
                "type": "modbus_tcp",
                "host": "10.0.10.22",
                "tags": [{ "name": "safety.door_open", "table": "coil", "address": 1 }]
            }
        })
        .to_string();
        assert!(
            dispatch_registry_envelope(&recovered, &bad_safety_tag)
                .unwrap_err()
                .starts_with("interlock_open:")
        );
        // - Scalar MQTT telemetry matches data.value condition and enforces connected check
        let reg_mqtt = json!({
            "version": 1, "id": "reg-mqtt", "storeId": "mqtt-store",
            "kind": "command", "name": "driver.register_profile",
            "payload": { "id": "sensor-1", "type": "mqtt", "brokerHost": "10.0.20.10", "autoConnect": true }
        })
        .to_string();
        dispatch_registry_envelope(&recovered, &reg_mqtt).unwrap();
        let mqtt_rule = json!({
            "version": 1, "id": "rule-mqtt", "storeId": "mqtt-store",
            "kind": "command", "name": "rule.upsert",
            "payload": {
                "id": "temp-high-alert",
                "name": "Temp >= 80",
                "eventType": "mqtt.telemetry_received",
                "conditions": [{ "path": "data.value", "operator": "greater_or_equal", "value": 80 }]
            }
        })
        .to_string();
        dispatch_registry_envelope(&recovered, &mqtt_rule).unwrap();
        let mqtt_ingest = json!({
            "version": 1, "id": "ing-mqtt", "storeId": "mqtt-store",
            "kind": "command", "name": "device.command",
            "payload": {
                "driverId": "sensor-1",
                "command": "ingest_telemetry",
                "params": { "topic": "aolinks/telemetry/furnace.temp", "value": 92 }
            }
        })
        .to_string();
        let mqtt_res: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &mqtt_ingest).unwrap())
                .unwrap();
        assert!(
            mqtt_res["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["event_type"] == "rule.matched")
        );

        let _ = std::fs::remove_file(&wal_path);
        let _ = std::fs::remove_dir(&wal_dir);
    }

    #[test]
    fn test_opcua_handshake_uns_rbe_historian_snf_and_isa18_alarms() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::thread;

        // 1. OPC UA Binary HELF/ACKF loopback handshake + writable node validation
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut buf = [0_u8; 64];
            let n = sock.read(&mut buf).unwrap();
            assert!(n >= 28);
            assert_eq!(&buf[0..4], b"HELF");
            let mut ack = Vec::with_capacity(28);
            ack.extend_from_slice(b"ACKF");
            ack.extend_from_slice(&28_u32.to_le_bytes());
            ack.extend_from_slice(&0_u32.to_le_bytes());
            ack.extend_from_slice(&65_536_u32.to_le_bytes());
            ack.extend_from_slice(&65_536_u32.to_le_bytes());
            ack.extend_from_slice(&(16_u32 * 1024 * 1024).to_le_bytes());
            ack.extend_from_slice(&4096_u32.to_le_bytes());
            sock.write_all(&ack).unwrap();
        });

        let mut ua = OpcUaDriver::new(
            "opcua-weld-01",
            OpcUaConfig {
                host: "127.0.0.1".to_string(),
                port,
                transport_mode: OpcUaTransportMode::TcpLive,
                allow_loopback: true,
                nodes: vec![
                    OpcUaNodeDefinition {
                        tag: "weld.current_ma".to_string(),
                        node_id: "ns=2;s=Weld.CurrentMa".to_string(),
                        writable: true,
                    },
                    OpcUaNodeDefinition {
                        tag: "weld.readonly_counter".to_string(),
                        node_id: "ns=2;i=1001".to_string(),
                        writable: false,
                    },
                ],
                ..OpcUaConfig::default()
            },
        );
        ua.connect().unwrap();
        handle.join().unwrap();
        ua.write_tag("weld.current_ma", &TagValue::Int(10000))
            .unwrap();
        assert_eq!(
            ua.read_tag("weld.current_ma").unwrap(),
            TagValue::Int(10000)
        );
        assert_eq!(
            ua.write_tag("weld.readonly_counter", &TagValue::Int(5))
                .unwrap_err()
                .code,
            "invalid_parameter"
        );

        // 2. ISA-95 UNS binding, Deadband RBE Historian, SnF Outbox, and ISA-18.2 Alarms + WAL
        let wal_dir = std::env::temp_dir().join("aolinks-scada-platform-test");
        let _ = std::fs::create_dir_all(&wal_dir);
        let wal_path = wal_dir.join("scada.jsonl");
        let _ = std::fs::remove_file(&wal_path);

        {
            let mut reg = TenantDriverRegistry::new();
            reg.enable_wal(wal_path.clone()).unwrap();

            let reg_ua = json!({
                "version": 1, "id": "reg-ua", "storeId": "factory-vn",
                "kind": "command", "name": "driver.register_profile",
                "payload": {
                    "id": "ua-bodyshop-01",
                    "type": "opcua",
                    "host": "10.0.40.15",
                    "port": 4840,
                    "autoConnect": true,
                    "nodes": [
                        { "tag": "temp_c", "nodeId": "ns=2;s=Oven.TempC", "writable": true }
                    ]
                }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &reg_ua).unwrap();

            // Bind UNS path with 2_000 milli (2 units) RBE deadband
            let bind_uns = json!({
                "version": 1, "id": "uns-1", "storeId": "factory-vn",
                "kind": "command", "name": "uns.bind_tag",
                "payload": {
                    "unsPath": "vinfast/hp/paint/oven_1/temp_c",
                    "driverId": "ua-bodyshop-01",
                    "tag": "temp_c",
                    "deadbandMilli": 2000
                }
            })
            .to_string();
            let bind_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &bind_uns).unwrap())
                    .unwrap();
            assert_eq!(bind_res["payload"]["birthStatus"], "DBIRTH");

            // Write 180 -> published; 181 (delta 1000 < 2000) -> RBE suppressed; 185 -> published!
            for (idx, val) in [180_i64, 181, 185].into_iter().enumerate() {
                let w = json!({
                    "version": 1, "id": format!("w-{idx}"), "storeId": "factory-vn",
                    "kind": "command", "name": "device.write_tag",
                    "payload": { "driverId": "ua-bodyshop-01", "tag": "temp_c", "value": val }
                })
                .to_string();
                dispatch_registry_envelope(&reg, &w).unwrap();
            }

            // OPC UA execute_command("write_node") also feeds UNS Historian & SnF (190 - 185 = 5 >= 2)
            let wn_ok = json!({
                "version": 1, "id": "wn-ok", "storeId": "factory-vn",
                "kind": "command", "name": "device.command",
                "payload": {
                    "driverId": "ua-bodyshop-01",
                    "command": "write_node",
                    "params": { "nodeId": "ns=2;s=Oven.TempC", "value": 190 }
                }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &wn_ok).unwrap();

            let hist = json!({
                "version": 1, "id": "hq-1", "storeId": "factory-vn",
                "kind": "query", "name": "historian.query",
                "payload": { "unsPath": "vinfast/hp/paint/oven_1/temp_c" }
            })
            .to_string();
            let hist_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &hist).unwrap()).unwrap();
            assert_eq!(hist_res["payload"]["count"], 3);

            let snf_peek = json!({
                "version": 1, "id": "snf-p", "storeId": "factory-vn",
                "kind": "query", "name": "snf.peek", "payload": { "limit": 10 }
            })
            .to_string();
            let snf_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &snf_peek).unwrap())
                    .unwrap();
            assert_eq!(snf_res["payload"]["bufferedCount"], 3);
            let max_seq = snf_res["payload"]["newestSeq"].as_u64().unwrap();

            let snf_ack = json!({
                "version": 1, "id": "snf-a", "storeId": "factory-vn",
                "kind": "command", "name": "snf.ack",
                "payload": { "upToSeq": max_seq }
            })
            .to_string();
            let ack_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &snf_ack).unwrap()).unwrap();
            assert_eq!(ack_res["payload"]["acked"], 3);
            assert_eq!(ack_res["payload"]["remainingCount"], 0);

            // Trip E-Stop auto-raises Critical ISA-18.2 alarm -> acknowledge -> shelve stays valid on active
            let trip = json!({
                "version": 1, "id": "trip-ua", "storeId": "factory-vn",
                "kind": "command", "name": "device.command",
                "payload": { "driverId": "ua-bodyshop-01", "command": "trip_estop", "params": {} }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &trip).unwrap();

            let ack_alarm = json!({
                "version": 1, "id": "ack-al", "storeId": "factory-vn",
                "kind": "command", "name": "alarm.acknowledge",
                "payload": { "id": "safety:ua-bodyshop-01:trip_estop", "actor": "manager-01" }
            })
            .to_string();
            let al_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &ack_alarm).unwrap())
                    .unwrap();
            assert_eq!(al_res["payload"]["state"], "active_acked");
        }

        // Verify UNS bindings & acknowledged safety alarm survive WAL restart cleanly!
        let mut recovered = TenantDriverRegistry::new();
        recovered.enable_wal(wal_path.clone()).unwrap();
        let uns_q = json!({
            "version": 1, "id": "uns-q", "storeId": "factory-vn",
            "kind": "query", "name": "uns.list", "payload": {}
        })
        .to_string();
        let uns_res: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &uns_q).unwrap()).unwrap();
        assert_eq!(uns_res["payload"]["count"], 1);

        let alarms_q = json!({
            "version": 1, "id": "al-q", "storeId": "factory-vn",
            "kind": "query", "name": "alarm.list", "payload": {}
        })
        .to_string();
        let alarms_res: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &alarms_q).unwrap())
                .unwrap();
        assert_eq!(alarms_res["payload"]["summary"]["activeCount"], 1);
        assert_eq!(alarms_res["payload"]["alarms"][0]["state"], "active_acked");

        // Clear acknowledged OPC UA safety alarm cleanly -> ClearedAcked (and shelve must be rejected)
        let clear_ua_alarm = json!({
            "version": 1, "id": "clr-ua", "storeId": "factory-vn",
            "kind": "command", "name": "alarm.clear",
            "payload": { "id": "safety:ua-bodyshop-01:trip_estop" }
        })
        .to_string();
        dispatch_registry_envelope(&recovered, &clear_ua_alarm).unwrap();

        let alarms_after: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &alarms_q).unwrap())
                .unwrap();
        assert_eq!(alarms_after["payload"]["summary"]["activeCount"], 0);
        assert_eq!(
            alarms_after["payload"]["alarms"][0]["state"],
            "cleared_acked"
        );

        let shelve_cleared = json!({
            "version": 1, "id": "sh-cleared", "storeId": "factory-vn",
            "kind": "command", "name": "alarm.shelve",
            "payload": { "id": "safety:ua-bodyshop-01:trip_estop", "actor": "manager-01", "durationSec": 120 }
        })
        .to_string();
        assert!(dispatch_registry_envelope(&recovered, &shelve_cleared).is_err());

        // Simulator reset_estop auto-clears its associated safety alarm cleanly
        for (id, cmd) in [("trip-sim", "trip_estop"), ("reset-sim", "reset_estop")] {
            let env = json!({
                "version": 1, "id": id, "storeId": "factory-vn",
                "kind": "command", "name": "device.command",
                "payload": { "driverId": "sim-warehouse-01", "command": cmd, "params": {} }
            })
            .to_string();
            dispatch_registry_envelope(&recovered, &env).unwrap();
        }
        let alarms_sim: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &alarms_q).unwrap())
                .unwrap();
        let sim_alarm = alarms_sim["payload"]["alarms"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["id"] == "safety:sim-warehouse-01:trip_estop")
            .unwrap();
        assert_eq!(sim_alarm["state"], "cleared_unacked");

        let _ = std::fs::remove_file(&wal_path);
        let _ = std::fs::remove_dir(&wal_dir);
    }

    #[test]
    fn test_isa88_recipes_watchdogs_historian_spc_and_reliability() {
        let wal_dir = std::env::temp_dir().join("aolinks-phase5-test");
        let _ = std::fs::create_dir_all(&wal_dir);
        let wal_path = wal_dir.join("phase5.jsonl");
        let _ = std::fs::remove_file(&wal_path);

        {
            let mut reg = TenantDriverRegistry::new();
            reg.enable_wal(wal_path.clone()).unwrap();

            // Connect simulator and bind UNS path
            let conn = json!({
                "version": 1, "id": "c-sim", "storeId": "factory-vn",
                "kind": "command", "name": "driver.connect",
                "payload": { "driverId": "sim-warehouse-01" }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &conn).unwrap();

            let bind = json!({
                "version": 1, "id": "u-sim", "storeId": "factory-vn",
                "kind": "command", "name": "uns.bind_tag",
                "payload": {
                    "unsPath": "slink/hcm/roastery/roaster_1/speed_rpm",
                    "driverId": "sim-warehouse-01",
                    "tag": "conveyor.speed_rpm",
                    "deadbandMilli": 0,
                    "watchdogTimeoutMs": 60_000
                }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &bind).unwrap();

            // Upsert recipe
            let rcp_upsert = json!({
                "version": 1, "id": "rcp-1", "storeId": "factory-vn",
                "kind": "command", "name": "recipe.upsert",
                "payload": {
                    "id": "roast-arabica-dark",
                    "name": "Rang Arabica Đậm",
                    "productCode": "COF-ARAB-01",
                    "setpoints": [
                        { "driverId": "sim-warehouse-01", "tag": "conveyor.speed_rpm", "targetValue": 212, "minValue": 200, "maxValue": 225, "unit": "RPM" }
                    ]
                }
            })
            .to_string();
            let saved: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &rcp_upsert).unwrap())
                    .unwrap();
            assert_eq!(saved["payload"]["version"], 1);
            assert_eq!(
                saved["payload"]["checksumSha256"].as_str().unwrap().len(),
                64
            );

            // Atomic validation: invalid target driver rejects cleanly without writing partial tags
            let bad_rcp = json!({
                "version": 1, "id": "rcp-bad", "storeId": "factory-vn",
                "kind": "command", "name": "recipe.upsert",
                "payload": {
                    "id": "partial-fail",
                    "name": "Fail Check",
                    "productCode": "COF-ERR",
                    "setpoints": [
                        { "driverId": "sim-warehouse-01", "tag": "conveyor.speed_rpm", "targetValue": 199 },
                        { "driverId": "missing-plc", "tag": "rpm", "targetValue": 100 }
                    ]
                }
            })
            .to_string();
            dispatch_registry_envelope(&reg, &bad_rcp).unwrap();
            let exec_bad = json!({
                "version": 1, "id": "ex-bad", "storeId": "factory-vn",
                "kind": "command", "name": "recipe.execute",
                "payload": { "recipeId": "partial-fail", "lotId": "LOT-00", "actor": "op1" }
            })
            .to_string();
            assert!(dispatch_registry_envelope(&reg, &exec_bad).is_err());

            // Execute valid recipe 5 times across 5 lots -> populates Historian -> pull SPC via unsPath!
            for lot_idx in 1..=5 {
                let exec = json!({
                    "version": 1, "id": format!("ex-{lot_idx}"), "storeId": "factory-vn",
                    "kind": "command", "name": "recipe.execute",
                    "payload": { "recipeId": "roast-arabica-dark", "lotId": format!("LOT-2026-{lot_idx:03}"), "actor": "roaster-op" }
                })
                .to_string();
                let res: serde_json::Value =
                    serde_json::from_str(&dispatch_registry_envelope(&reg, &exec).unwrap())
                        .unwrap();
                assert_eq!(res["payload"]["lot"]["status"], "executed");
            }

            let spc_uns = json!({
                "version": 1, "id": "spc-uns", "storeId": "factory-vn",
                "kind": "command", "name": "analytics.evaluate_spc",
                "payload": {
                    "unsPath": "slink/hcm/roastery/roaster_1/speed_rpm",
                    "lsl": 200, "targetValue": 212, "usl": 225,
                    "sampleUnit": "unit"
                }
            })
            .to_string();
            let spc_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &spc_uns).unwrap()).unwrap();
            assert_eq!(spc_res["payload"]["sampleCount"], 5);
            assert_eq!(
                spc_res["payload"]["capabilityGrade"],
                "six_sigma_zero_drift"
            );

            let lots_q = json!({
                "version": 1, "id": "lot-q", "storeId": "factory-vn",
                "kind": "query", "name": "lot.list", "payload": { "limit": 10 }
            })
            .to_string();
            let lots_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &lots_q).unwrap()).unwrap();
            assert_eq!(lots_res["payload"]["count"], 5);

            // Check reliability KPIs
            let rel_q = json!({
                "version": 1, "id": "rel-q", "storeId": "factory-vn",
                "kind": "query", "name": "analytics.reliability", "payload": { "windowMs": 3_600_000 }
            })
            .to_string();
            let rel_res: serde_json::Value =
                serde_json::from_str(&dispatch_registry_envelope(&reg, &rel_q).unwrap()).unwrap();
            assert_eq!(rel_res["payload"]["healthGrade"], "nominal");
        }

        // Verify overview exposes slim recipes & recentLots, then test recipe.delete + safety.estop_all WAL recovery
        let mut recovered = TenantDriverRegistry::new();
        recovered.enable_wal(wal_path.clone()).unwrap();
        let ov_q = json!({
            "version": 1, "id": "ov-q", "storeId": "factory-vn",
            "kind": "query", "name": "engine.overview", "payload": {}
        })
        .to_string();
        let ov: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &ov_q).unwrap()).unwrap();
        assert_eq!(ov["payload"]["recipeCount"], 2);
        assert_eq!(ov["payload"]["recipes"].as_array().unwrap().len(), 2);
        assert!(ov["payload"]["latestEventSeq"].is_u64());

        // Delete 1 recipe -> persists across WAL reload
        let del_rcp = json!({
            "version": 1, "id": "del-rcp", "storeId": "factory-vn",
            "kind": "command", "name": "recipe.delete", "payload": { "id": "partial-fail" }
        })
        .to_string();
        let del_res: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &del_rcp).unwrap())
                .unwrap();
        assert_eq!(del_res["payload"]["deleted"], true);

        // Register a 2nd driver and test atomic store-wide E-Stop trip & door-interlock reset block
        let reg2 = json!({
            "version": 1, "id": "reg-2", "storeId": "factory-vn",
            "kind": "command", "name": "driver.register_profile",
            "payload": { "id": "sim-line-02", "type": "simulator" }
        })
        .to_string();
        dispatch_registry_envelope(&recovered, &reg2).unwrap();

        let trip_all = json!({
            "version": 1, "id": "estop-trip-1", "storeId": "factory-vn",
            "kind": "command", "name": "safety.estop_all", "payload": { "action": "trip", "reason": "Test line trip" }
        })
        .to_string();
        let trip_res: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &trip_all).unwrap())
                .unwrap();
        assert_eq!(trip_res["payload"]["safetyInterlockActive"], true);
        assert_eq!(
            trip_res["payload"]["affectedDrivers"]
                .as_array()
                .unwrap()
                .len(),
            2
        );

        // Open door on line-02 -> store-wide reset must fail atomically BEFORE clearing sim-warehouse-01
        let open_door = json!({
            "version": 1, "id": "door-2", "storeId": "factory-vn",
            "kind": "command", "name": "device.command",
            "payload": { "driverId": "sim-line-02", "command": "open_safety_door", "params": {} }
        })
        .to_string();
        dispatch_registry_envelope(&recovered, &open_door).unwrap();

        let reset_blocked = json!({
            "version": 1, "id": "estop-reset-bad", "storeId": "factory-vn",
            "kind": "command", "name": "safety.estop_all", "payload": { "action": "reset" }
        })
        .to_string();
        let reset_err = dispatch_registry_envelope(&recovered, &reset_blocked).unwrap_err();
        assert!(
            reset_err.starts_with("interlock_open:"),
            "expected interlock_open, got {reset_err}"
        );

        // Close door -> wildcard reset succeeds
        let close_door = json!({
            "version": 1, "id": "door-2-cls", "storeId": "factory-vn",
            "kind": "command", "name": "device.command",
            "payload": { "driverId": "sim-line-02", "command": "close_safety_door", "params": {} }
        })
        .to_string();
        dispatch_registry_envelope(&recovered, &close_door).unwrap();

        let reset_all = json!({
            "version": 1, "id": "estop-reset-ok", "storeId": "factory-vn",
            "kind": "command", "name": "device.command",
            "payload": { "driverId": "*", "command": "reset_estop", "params": {} }
        })
        .to_string();
        let reset_res: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &reset_all).unwrap())
                .unwrap();
        assert_eq!(reset_res["payload"]["safetyInterlockActive"], false);

        // Mixed simulator + physical driver: reset_all must fail BEFORE clearing simulator E-Stop!
        let reg_modbus = json!({
            "version": 1, "id": "reg-mb", "storeId": "factory-vn",
            "kind": "command", "name": "driver.register_profile",
            "payload": { "id": "z-modbus-01", "type": "modbus_tcp", "host": "10.0.0.5", "autoConnect": false }
        })
        .to_string();
        dispatch_registry_envelope(&recovered, &reg_modbus).unwrap();
        dispatch_registry_envelope(&recovered, &trip_all).unwrap();
        let mixed_reset_err = dispatch_registry_envelope(
            &recovered,
            &json!({
                "version": 1, "id": "mixed-reset", "storeId": "factory-vn",
                "kind": "command", "name": "safety.estop_all", "payload": { "action": "reset" }
            })
            .to_string(),
        )
        .unwrap_err();
        assert!(mixed_reset_err.starts_with("interlock_open:"));
        let ov_mixed: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered, &ov_q).unwrap()).unwrap();
        let sim_dev = ov_mixed["payload"]["devices"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["id"] == "sim-warehouse-01")
            .unwrap();
        assert_eq!(sim_dev["safetyEstop"], true);

        drop(recovered);
        let mut recovered2 = TenantDriverRegistry::new();
        recovered2.enable_wal(wal_path.clone()).unwrap();
        let ov2: serde_json::Value =
            serde_json::from_str(&dispatch_registry_envelope(&recovered2, &ov_q).unwrap()).unwrap();
        assert_eq!(ov2["payload"]["recipeCount"], 1);
        assert_eq!(ov2["payload"]["engine"]["safetyInterlockActive"], true);

        let _ = std::fs::remove_file(&wal_path);
        let _ = std::fs::remove_dir(&wal_dir);
    }
}
