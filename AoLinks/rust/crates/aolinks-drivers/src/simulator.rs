use crate::types::{
    DeviceDriver, DeviceEvent, DriverError, DriverSafetyState, DriverStatus, TagValue,
    is_safety_tag, push_bounded_event,
};
use serde_json::json;
use std::collections::{BTreeMap, VecDeque};

pub struct DigitalTwinSimulator {
    id: String,
    safety: DriverSafetyState,
    tags: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
    event_seq: u64,
}

impl DigitalTwinSimulator {
    pub fn new(id: impl Into<String>) -> Self {
        let mut tags = BTreeMap::new();
        tags.insert("conveyor.power".to_string(), TagValue::Bool(false));
        tags.insert("conveyor.speed_rpm".to_string(), TagValue::Int(0));
        tags.insert("sorter.lane_1".to_string(), TagValue::Bool(false));
        tags.insert("sorter.lane_2".to_string(), TagValue::Bool(false));
        tags.insert("sorter.lane_3".to_string(), TagValue::Bool(false));
        tags.insert("scale.weight_grams".to_string(), TagValue::Int(0));
        tags.insert("scale.stable".to_string(), TagValue::Bool(true));
        tags.insert(
            "scanner.barcode".to_string(),
            TagValue::String(String::new()),
        );
        tags.insert("safety.estop_active".to_string(), TagValue::Bool(false));
        tags.insert("safety.door_open".to_string(), TagValue::Bool(false));

        Self {
            id: id.into(),
            safety: DriverSafetyState::new(DriverStatus::Connected),
            tags,
            pending_events: VecDeque::new(),
            event_seq: 0,
        }
    }

    pub fn emit_simulated_scan(&mut self, barcode: &str) {
        self.tags.insert(
            "scanner.barcode".to_string(),
            TagValue::String(barcode.to_string()),
        );
        push_bounded_event(
            &mut self.pending_events,
            &mut self.event_seq,
            &self.id,
            "barcode.scanned",
            Some("scanner.barcode".to_string()),
            Some(TagValue::String(barcode.to_string())),
            json!({ "barcode": barcode }),
        );
    }

    pub fn emit_simulated_weight(&mut self, weight_grams: i64) {
        self.tags.insert(
            "scale.weight_grams".to_string(),
            TagValue::Int(weight_grams),
        );
        self.tags
            .insert("scale.stable".to_string(), TagValue::Bool(true));
        push_bounded_event(
            &mut self.pending_events,
            &mut self.event_seq,
            &self.id,
            "scale.weight_updated",
            Some("scale.weight_grams".to_string()),
            Some(TagValue::Int(weight_grams)),
            json!({ "weight_grams": weight_grams }),
        );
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
        self.safety.effective_status(&self.tags)
    }

    fn connect(&mut self) -> Result<(), DriverError> {
        self.safety.connect(&self.tags)
    }

    fn disconnect(&mut self) -> Result<(), DriverError> {
        self.safety.disconnect(&self.tags)
    }

    fn read_tag(&self, tag: &str) -> Result<TagValue, DriverError> {
        self.tags
            .get(tag)
            .cloned()
            .ok_or_else(|| DriverError::tag_not_found(tag))
    }

    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError> {
        if is_safety_tag(tag) {
            return Err(DriverError::interlock_open(
                "Safety interlock tags are read-only; use trip_estop / reset_estop commands.",
            ));
        }
        self.safety.check_operational(&self.id, &self.tags, true)?;

        if !self.tags.contains_key(tag) {
            return Err(DriverError::tag_not_found(tag));
        }

        self.tags.insert(tag.to_string(), value.clone());
        push_bounded_event(
            &mut self.pending_events,
            &mut self.event_seq,
            &self.id,
            "tag.written",
            Some(tag.to_string()),
            Some(value.clone()),
            json!({ "tag": tag, "value": value }),
        );
        Ok(())
    }

    fn execute_command(
        &mut self,
        command: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, DriverError> {
        match command {
            "start_conveyor" => {
                self.safety.check_operational(&self.id, &self.tags, true)?;
                let speed = params
                    .get("speed_rpm")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(60);
                if !(0..=5000).contains(&speed) {
                    return Err(DriverError::invalid_parameter(
                        "Conveyor speed_rpm must be within 0..=5000",
                    ));
                }
                self.tags
                    .insert("conveyor.power".to_string(), TagValue::Bool(true));
                self.tags
                    .insert("conveyor.speed_rpm".to_string(), TagValue::Int(speed));
                Ok(json!({ "status": "running", "speed_rpm": speed }))
            }
            "stop_conveyor" => {
                self.tags
                    .insert("conveyor.power".to_string(), TagValue::Bool(false));
                self.tags
                    .insert("conveyor.speed_rpm".to_string(), TagValue::Int(0));
                Ok(json!({ "status": "stopped" }))
            }
            "divert_package" => {
                self.safety.check_operational(&self.id, &self.tags, true)?;
                let lane = params
                    .get("lane")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing lane number (1-3)"))?;
                let tag_name = format!("sorter.lane_{lane}");
                if !self.tags.contains_key(&tag_name) {
                    return Err(DriverError::invalid_parameter(format!(
                        "Invalid lane {lane}"
                    )));
                }
                self.tags.insert(tag_name.clone(), TagValue::Bool(true));
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "package.diverted",
                    Some(tag_name),
                    Some(TagValue::Bool(true)),
                    json!({ "lane": lane, "diverted": true }),
                );
                Ok(json!({ "diverted_to_lane": lane, "status": "actuated" }))
            }
            "trip_estop" => {
                self.tags
                    .insert("conveyor.power".to_string(), TagValue::Bool(false));
                self.tags
                    .insert("conveyor.speed_rpm".to_string(), TagValue::Int(0));
                self.safety.trip_estop(
                    &self.id,
                    &mut self.tags,
                    &mut self.pending_events,
                    &mut self.event_seq,
                );
                Ok(json!({ "estop_active": true }))
            }
            "reset_estop" => {
                let next_status = self.safety.reset_estop(
                    &self.id,
                    &mut self.tags,
                    &mut self.pending_events,
                    &mut self.event_seq,
                )?;
                Ok(json!({ "estop_active": false, "status": next_status }))
            }
            "open_safety_door" => {
                self.tags
                    .insert("safety.door_open".to_string(), TagValue::Bool(true));
                self.tags
                    .insert("conveyor.power".to_string(), TagValue::Bool(false));
                self.tags
                    .insert("conveyor.speed_rpm".to_string(), TagValue::Int(0));
                Ok(json!({ "door_open": true }))
            }
            "close_safety_door" => {
                self.tags
                    .insert("safety.door_open".to_string(), TagValue::Bool(false));
                Ok(json!({ "door_open": false }))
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
                self.safety.check_operational(&self.id, &self.tags, true)?;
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
