pub mod dispatcher;
pub mod manager;
pub mod modbus;
pub mod mqtt;
pub mod serial;
pub mod simulator;
pub mod types;

pub use dispatcher::dispatch_envelope;
pub use manager::DriverManager;
pub use modbus::{ModbusTable, ModbusTagDefinition, ModbusTcpConfig, ModbusTcpDriver};
pub use mqtt::{MqttDriver, MqttDriverConfig};
pub use serial::{SerialDeviceProfile, SerialDriver, SerialPortConfig};
pub use simulator::DigitalTwinSimulator;
pub use types::{DeviceDriver, DeviceEvent, DriverError, DriverStatus, TagValue};

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_simulator_basic_tags_and_safety_estop() {
        let mut sim = DigitalTwinSimulator::new("sim-warehouse-01");
        assert_eq!(sim.status(), DriverStatus::Connected);

        // Read initial conveyor state
        let power = sim.read_tag("conveyor.power").unwrap();
        assert_eq!(power, TagValue::Bool(false));

        // Start conveyor
        let res = sim.execute_command("start_conveyor", &json!({ "speed_rpm": 120 })).unwrap();
        assert_eq!(res["status"], "running");
        assert_eq!(sim.read_tag("conveyor.power").unwrap(), TagValue::Bool(true));
        assert_eq!(sim.read_tag("conveyor.speed_rpm").unwrap(), TagValue::Int(120));

        // Trip emergency stop (hardware safety interlock)
        let estop_res = sim.execute_command("trip_estop", &json!({})).unwrap();
        assert_eq!(estop_res["estop_active"], true);
        assert_eq!(sim.status(), DriverStatus::EmergencyStopped);
        assert_eq!(sim.read_tag("conveyor.power").unwrap(), TagValue::Bool(false));

        // Attempting to start conveyor while E-Stop is active MUST fail
        let err = sim.execute_command("start_conveyor", &json!({ "speed_rpm": 60 })).unwrap_err();
        assert_eq!(err.code, "emergency_stop_active");

        // Attempting to divert package while E-Stop is active MUST fail
        let divert_err = sim.execute_command("divert_package", &json!({ "lane": 1 })).unwrap_err();
        assert_eq!(divert_err.code, "emergency_stop_active");

        // Reset E-Stop
        sim.execute_command("reset_estop", &json!({})).unwrap();
        assert_eq!(sim.status(), DriverStatus::Connected);

        // Now starting conveyor succeeds again
        sim.execute_command("start_conveyor", &json!({ "speed_rpm": 60 })).unwrap();
        assert_eq!(sim.read_tag("conveyor.power").unwrap(), TagValue::Bool(true));
    }

    #[test]
    fn test_driver_manager_routing_and_events() {
        let mut mgr = DriverManager::new();
        let sim = Box::new(DigitalTwinSimulator::new("sim-01"));
        mgr.register(sim);

        assert_eq!(mgr.list_drivers().len(), 1);

        // Read tag via manager
        let val = mgr.read_tag("sim-01", "scale.stable").unwrap();
        assert_eq!(val, TagValue::Bool(true));

        // Execute divert command
        let result = mgr.execute_command("sim-01", "divert_package", &json!({ "lane": 2 })).unwrap();
        assert_eq!(result["diverted_to_lane"], 2);

        // Collect events
        let events = mgr.poll_all_events();
        assert!(!events.is_empty());
        assert_eq!(events[0].event_type, "package.diverted");
    }

    #[test]
    fn test_serial_scale_frame_parser() {
        let frame = "ST,GS,+0012.50kg";
        let (grams, stable) = SerialDriver::parse_scale_ascii_frame(frame).unwrap();
        assert_eq!(grams, 12500);
        assert_eq!(stable, true);

        let unstable_frame = "US,GS,+0005.20kg";
        let (grams, stable) = SerialDriver::parse_scale_ascii_frame(unstable_frame).unwrap();
        assert_eq!(grams, 5200);
        assert_eq!(stable, false);
    }

    #[test]
    fn test_dispatch_envelope_device_list_and_command() {
        let mut mgr = DriverManager::new();
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-warehouse-01")));

        // Test device.list query
        let query_json = serde_json::json!({
            "version": 1,
            "id": "q1",
            "kind": "query",
            "name": "device.list",
            "payload": {}
        })
        .to_string();
        let list_res = dispatch_envelope(&mut mgr, &query_json).unwrap();
        let parsed_list: serde_json::Value = serde_json::from_str(&list_res).unwrap();
        assert_eq!(parsed_list["kind"], "result");
        let drivers = parsed_list["payload"]["drivers"].as_array().unwrap();
        assert_eq!(drivers.len(), 1);
        assert_eq!(drivers[0]["id"], "sim-warehouse-01");
        assert!(drivers[0]["tags"].is_object());

        // Test simulate_scan command
        let scan_cmd = serde_json::json!({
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
        let scan_res = dispatch_envelope(&mut mgr, &scan_cmd).unwrap();
        let parsed_scan: serde_json::Value = serde_json::from_str(&scan_res).unwrap();
        assert_eq!(parsed_scan["payload"]["status"], "scanned");
        assert_eq!(parsed_scan["payload"]["barcode"], "SP-998877");
        let events = parsed_scan["events"].as_array().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["event_type"], "barcode.scanned");
    }

    #[test]
    fn test_deterministic_btreemap_ordering_and_monotonic_event_seq() {
        let mut mgr = DriverManager::new();
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-z")));
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-a")));

        let listed = mgr.list_drivers();
        let ids: Vec<&str> = listed.iter().map(|(id, _, _, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["sim-a", "sim-z"]);

        // Snapshot tags keys must be deterministically sorted (BTreeMap)
        let tag_keys: Vec<String> = listed[0].3.as_object().unwrap().keys().cloned().collect();
        let mut sorted_keys = tag_keys.clone();
        sorted_keys.sort();
        assert_eq!(tag_keys, sorted_keys);

        // Emit rapid bursts within the same millisecond and verify monotonic unique event IDs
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

        let bp_req = json!({
            "version": 1,
            "id": "bp-001",
            "kind": "query",
            "name": "orchestrator.blueprint",
            "payload": {}
        })
        .to_string();
        let bp_res: serde_json::Value =
            serde_json::from_str(&dispatch_envelope(&mut mgr, &bp_req).unwrap()).unwrap();
        assert_eq!(bp_res["name"], "orchestrator.blueprint.result");
        assert_eq!(bp_res["payload"]["pipelineId"], "automotive_factory_v1");

        // Trip hardware E-Stop on DriverManager
        mgr.execute_command("sim-warehouse-01", "trip_estop", &json!({}))
            .unwrap();
        assert!(mgr.has_emergency_stop());

        let run_req = json!({
            "version": 1,
            "id": "auto-001",
            "kind": "command",
            "name": "orchestrator.run_automotive",
            "payload": { "runs": 10, "mode": "zero_drift" }
        })
        .to_string();
        let err = dispatch_envelope(&mut mgr, &run_req).unwrap_err();
        assert!(err.starts_with("emergency_stop_active:"));

        // Blueprint query still works while E-Stop is active
        assert!(dispatch_envelope(&mut mgr, &bp_req).is_ok());

        // Reset E-Stop and verify orchestrator runs cleanly
        mgr.execute_command("sim-warehouse-01", "reset_estop", &json!({}))
            .unwrap();
        let run_res: serde_json::Value =
            serde_json::from_str(&dispatch_envelope(&mut mgr, &run_req).unwrap()).unwrap();
        assert_eq!(run_res["name"], "orchestrator.run_automotive.result");
        assert_eq!(run_res["payload"]["packmlState"], "Complete");
        assert_eq!(run_res["payload"]["zeroDriftVerified"], true);
    }
}
