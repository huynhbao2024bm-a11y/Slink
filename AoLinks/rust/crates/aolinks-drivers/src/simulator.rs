use crate::types::{DeviceDriver, DeviceEvent, DriverError, DriverStatus, TagValue};
use serde_json::json;
use std::collections::{BTreeMap, VecDeque};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub struct DigitalTwinSimulator {
    id: String,
    status: DriverStatus,
    tags: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
    event_seq: u64,
}

impl DigitalTwinSimulator {
    pub fn new(id: impl Into<String>) -> Self {
        let mut tags = BTreeMap::new();
        // Initialize default tags
        tags.insert("conveyor.power".to_string(), TagValue::Bool(false));
        tags.insert("conveyor.speed_rpm".to_string(), TagValue::Int(0));
        tags.insert("sorter.lane_1".to_string(), TagValue::Bool(false));
        tags.insert("sorter.lane_2".to_string(), TagValue::Bool(false));
        tags.insert("sorter.lane_3".to_string(), TagValue::Bool(false));
        tags.insert("scale.weight_grams".to_string(), TagValue::Int(0));
        tags.insert("scale.stable".to_string(), TagValue::Bool(true));
        tags.insert("scanner.barcode".to_string(), TagValue::String(String::new()));
        tags.insert("safety.estop_active".to_string(), TagValue::Bool(false));
        tags.insert("safety.door_open".to_string(), TagValue::Bool(false));

        Self {
            id: id.into(),
            status: DriverStatus::Connected,
            tags,
            pending_events: VecDeque::new(),
            event_seq: 0,
        }
    }

    fn next_event_id(&mut self) -> String {
        self.event_seq = self.event_seq.saturating_add(1);
        format!("{}-evt-{:06}", self.id, self.event_seq)
    }

    fn check_safety(&self) -> Result<(), DriverError> {
        if let Some(TagValue::Bool(true)) = self.tags.get("safety.estop_active") {
            return Err(DriverError::emergency_stop_active());
        }
        if let Some(TagValue::Bool(true)) = self.tags.get("safety.door_open") {
            return Err(DriverError::new(
                "interlock_open",
                "Safety door interlock is open. Mechanical movement inhibited.",
            ));
        }
        Ok(())
    }

    pub fn emit_simulated_scan(&mut self, barcode: &str) {
        self.tags
            .insert("scanner.barcode".to_string(), TagValue::String(barcode.to_string()));
        let timestamp = now_ms();
        let event_id = self.next_event_id();
        self.pending_events.push_back(DeviceEvent {
            id: event_id,
            device_id: self.id.clone(),
            event_type: "barcode.scanned".to_string(),
            tag: Some("scanner.barcode".to_string()),
            value: Some(TagValue::String(barcode.to_string())),
            payload: json!({ "barcode": barcode }),
            timestamp_ms: timestamp,
        });
    }

    pub fn emit_simulated_weight(&mut self, weight_grams: i64) {
        self.tags
            .insert("scale.weight_grams".to_string(), TagValue::Int(weight_grams));
        self.tags.insert("scale.stable".to_string(), TagValue::Bool(true));
        let timestamp = now_ms();
        let event_id = self.next_event_id();
        self.pending_events.push_back(DeviceEvent {
            id: event_id,
            device_id: self.id.clone(),
            event_type: "scale.weight_updated".to_string(),
            tag: Some("scale.weight_grams".to_string()),
            value: Some(TagValue::Int(weight_grams)),
            payload: json!({ "weight_grams": weight_grams }),
            timestamp_ms: timestamp,
        });
    }
}

impl DeviceDriver for DigitalTwinSimulator {
    fn id(&self) -> &str {
        &self.id
    }

    fn protocol(&self) -> &str {
        "simulator/digital-twin"
    }

    fn status(&self) -> DriverStatus {
        if let Some(TagValue::Bool(true)) = self.tags.get("safety.estop_active") {
            DriverStatus::EmergencyStopped
        } else {
            self.status.clone()
        }
    }

    fn connect(&mut self) -> Result<(), DriverError> {
        self.status = DriverStatus::Connected;
        Ok(())
    }

    fn disconnect(&mut self) -> Result<(), DriverError> {
        self.status = DriverStatus::Disconnected;
        Ok(())
    }

    fn read_tag(&self, tag: &str) -> Result<TagValue, DriverError> {
        self.tags
            .get(tag)
            .cloned()
            .ok_or_else(|| DriverError::tag_not_found(tag))
    }

    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError> {
        if tag.starts_with("conveyor.") || tag.starts_with("sorter.") {
            self.check_safety()?;
        }

        if !self.tags.contains_key(tag) {
            return Err(DriverError::tag_not_found(tag));
        }

        self.tags.insert(tag.to_string(), value.clone());
        let timestamp = now_ms();
        let event_id = self.next_event_id();
        self.pending_events.push_back(DeviceEvent {
            id: event_id,
            device_id: self.id.clone(),
            event_type: "tag.written".to_string(),
            tag: Some(tag.to_string()),
            value: Some(value.clone()),
            payload: json!({ "tag": tag, "value": value }),
            timestamp_ms: timestamp,
        });
        Ok(())
    }

    fn execute_command(
        &mut self,
        command: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, DriverError> {
        match command {
            "start_conveyor" => {
                self.check_safety()?;
                let speed = params
                    .get("speed_rpm")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(60);
                self.tags.insert("conveyor.power".to_string(), TagValue::Bool(true));
                self.tags.insert("conveyor.speed_rpm".to_string(), TagValue::Int(speed));
                Ok(json!({ "status": "running", "speed_rpm": speed }))
            }
            "stop_conveyor" => {
                self.tags.insert("conveyor.power".to_string(), TagValue::Bool(false));
                self.tags.insert("conveyor.speed_rpm".to_string(), TagValue::Int(0));
                Ok(json!({ "status": "stopped" }))
            }
            "divert_package" => {
                self.check_safety()?;
                let lane = params
                    .get("lane")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing lane number (1-3)"))?;
                let tag_name = format!("sorter.lane_{lane}");
                if !self.tags.contains_key(&tag_name) {
                    return Err(DriverError::invalid_parameter(format!("Invalid lane {lane}")));
                }
                self.tags.insert(tag_name.clone(), TagValue::Bool(true));
                let timestamp = now_ms();
                let event_id = self.next_event_id();
                self.pending_events.push_back(DeviceEvent {
                    id: event_id,
                    device_id: self.id.clone(),
                    event_type: "package.diverted".to_string(),
                    tag: Some(tag_name),
                    value: Some(TagValue::Bool(true)),
                    payload: json!({ "lane": lane, "diverted": true }),
                    timestamp_ms: timestamp,
                });
                Ok(json!({ "diverted_to_lane": lane, "status": "actuated" }))
            }
            "trip_estop" => {
                self.tags.insert("safety.estop_active".to_string(), TagValue::Bool(true));
                self.tags.insert("conveyor.power".to_string(), TagValue::Bool(false));
                self.tags.insert("conveyor.speed_rpm".to_string(), TagValue::Int(0));
                self.status = DriverStatus::EmergencyStopped;
                let timestamp = now_ms();
                let event_id = self.next_event_id();
                self.pending_events.push_back(DeviceEvent {
                    id: event_id,
                    device_id: self.id.clone(),
                    event_type: "safety.estop_tripped".to_string(),
                    tag: Some("safety.estop_active".to_string()),
                    value: Some(TagValue::Bool(true)),
                    payload: json!({ "emergency_stop": true }),
                    timestamp_ms: timestamp,
                });
                Ok(json!({ "estop_active": true }))
            }
            "reset_estop" => {
                self.tags.insert("safety.estop_active".to_string(), TagValue::Bool(false));
                self.status = DriverStatus::Connected;
                Ok(json!({ "estop_active": false, "status": "ready" }))
            }
            "simulate_scan" => {
                let barcode = params
                    .get("barcode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("8934567890123");
                self.emit_simulated_scan(barcode);
                Ok(json!({ "status": "scanned", "barcode": barcode }))
            }
            "simulate_weight" => {
                let weight = params
                    .get("weight_grams")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(500);
                self.emit_simulated_weight(weight);
                Ok(json!({ "status": "weighted", "weight_grams": weight }))
            }
            "tare_scale" => {
                self.emit_simulated_weight(0);
                Ok(json!({ "status": "tared", "weight_grams": 0 }))
            }
            _ => Err(DriverError::invalid_parameter(format!(
                "Unknown command: '{command}'"
            ))),
        }
    }

    fn poll_events(&mut self) -> Vec<DeviceEvent> {
        self.pending_events.drain(..).collect()
    }

    fn snapshot_tags(&self) -> serde_json::Value {
        json!(self.tags)
    }
}
