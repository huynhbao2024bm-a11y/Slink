pub mod manager;
pub mod modbus;
pub mod mqtt;
pub mod serial;
pub mod simulator;
pub mod types;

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
}
