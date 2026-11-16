use crate::types::{
    DeviceDriver, DeviceEvent, DriverError, DriverSafetyState, DriverStatus, MAX_DYNAMIC_TAGS,
    TagValue, is_safety_tag, push_bounded_event, valid_tag_key,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MqttDriverConfig {
    pub broker_host: String,
    pub broker_port: u16,
    pub client_id: String,
    pub telemetry_topic_prefix: String,
    pub command_topic_prefix: String,
    pub qos: u8,
    pub keep_alive_sec: u16,
}

impl Default for MqttDriverConfig {
    fn default() -> Self {
        Self {
            broker_host: "127.0.0.1".to_string(),
            broker_port: 1883,
            client_id: "aolinks-edge-gateway".to_string(),
            telemetry_topic_prefix: "aolinks/telemetry".to_string(),
            command_topic_prefix: "aolinks/commands".to_string(),
            qos: 1,
            keep_alive_sec: 60,
        }
    }
}

pub fn valid_mqtt_topic_prefix(prefix: &str) -> bool {
    let trimmed = prefix.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 128
        && !trimmed.starts_with('/')
        && !trimmed.ends_with('/')
        && !trimmed.contains("//")
        && trimmed
            .split('/')
            .all(|seg| !seg.is_empty() && seg != "." && seg != "..")
        && trimmed
            .chars()
            .all(|c| !c.is_control() && !c.is_whitespace() && c != '#' && c != '+')
}

pub struct MqttDriver {
    id: String,
    config: MqttDriverConfig,
    safety: DriverSafetyState,
    tag_cache: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
    event_seq: u64,
}

impl MqttDriver {
    pub fn new(id: impl Into<String>, config: MqttDriverConfig) -> Self {
        let mut tag_cache = BTreeMap::new();
        tag_cache.insert("safety.estop_active".to_string(), TagValue::Bool(false));
        tag_cache.insert("safety.door_open".to_string(), TagValue::Bool(false));
        Self {
            id: id.into(),
            config,
            safety: DriverSafetyState::new(DriverStatus::Disconnected),
            tag_cache,
            pending_events: VecDeque::new(),
            event_seq: 0,
        }
    }

    pub fn handle_incoming_telemetry(&mut self, topic: &str, payload_json: &serde_json::Value) {
        let tag = topic
            .strip_prefix(&format!("{}/", self.config.telemetry_topic_prefix))
            .unwrap_or(topic)
            .to_string();

        if !valid_tag_key(&tag) {
            return;
        }
        // External telemetry may latch safety alarms to true, never clear active E-Stop / door interlock
        if is_safety_tag(&tag) {
            if payload_json.as_bool() == Some(true) && tag == "safety.estop_active" {
                self.safety.trip_estop(
                    &self.id,
                    &mut self.tag_cache,
                    &mut self.pending_events,
                    &mut self.event_seq,
                );
            } else if payload_json.as_bool() == Some(true) && tag == "safety.door_open" {
                self.tag_cache.insert(tag, TagValue::Bool(true));
            }
            return;
        }
        if !self.tag_cache.contains_key(&tag) && self.tag_cache.len() >= MAX_DYNAMIC_TAGS {
            return;
        }

        let val = if let Some(b) = payload_json.as_bool() {
            TagValue::Bool(b)
        } else if let Some(i) = payload_json.as_i64() {
            TagValue::Int(i)
        } else if let Some(f) = payload_json.as_f64() {
            TagValue::Float(f)
        } else if let Some(s) = payload_json.as_str() {
            TagValue::String(s.to_string())
        } else {
            TagValue::String(payload_json.to_string())
        };

        self.tag_cache.insert(tag.clone(), val.clone());
        push_bounded_event(
            &mut self.pending_events,
            &mut self.event_seq,
            &self.id,
            "mqtt.telemetry_received",
            Some(tag),
            Some(val),
            payload_json.clone(),
        );
    }
}

impl DeviceDriver for MqttDriver {
    fn id(&self) -> &str {
        &self.id
    }

    fn protocol(&self) -> &str {
        "iiot/mqtt-v311"
    }

    fn status(&self) -> DriverStatus {
        self.safety.effective_status(&self.tag_cache)
    }

    fn connect(&mut self) -> Result<(), DriverError> {
        self.safety.connect(&self.tag_cache)
    }

    fn disconnect(&mut self) -> Result<(), DriverError> {
        self.safety.disconnect(&self.tag_cache)
    }

    fn read_tag(&self, tag: &str) -> Result<TagValue, DriverError> {
        self.tag_cache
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
        self.safety
            .check_operational(&self.id, &self.tag_cache, true)?;
        if !valid_tag_key(tag) {
            return Err(DriverError::invalid_parameter("Invalid MQTT tag key"));
        }
        if !self.tag_cache.contains_key(tag) && self.tag_cache.len() >= MAX_DYNAMIC_TAGS {
            return Err(DriverError::invalid_parameter(
                "Tag limit exceeded for MQTT driver",
            ));
        }
        self.tag_cache.insert(tag.to_string(), value.clone());
        Ok(())
    }

    fn execute_command(
        &mut self,
        command: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, DriverError> {
        match command {
            "trip_estop" => {
                self.safety.trip_estop(
                    &self.id,
                    &mut self.tag_cache,
                    &mut self.pending_events,
                    &mut self.event_seq,
                );
                Ok(serde_json::json!({ "estop_active": true }))
            }
            "reset_estop" => {
                let status = self.safety.reset_estop(
                    &self.id,
                    &mut self.tag_cache,
                    &mut self.pending_events,
                    &mut self.event_seq,
                )?;
                Ok(serde_json::json!({ "estop_active": false, "status": status }))
            }
            "open_safety_door" => {
                self.tag_cache
                    .insert("safety.door_open".to_string(), TagValue::Bool(true));
                Ok(serde_json::json!({ "door_open": true }))
            }
            "close_safety_door" => {
                self.tag_cache
                    .insert("safety.door_open".to_string(), TagValue::Bool(false));
                Ok(serde_json::json!({ "door_open": false }))
            }
            _ => {
                self.safety
                    .check_operational(&self.id, &self.tag_cache, true)?;
                let clean_cmd = command.trim();
                if clean_cmd.is_empty()
                    || clean_cmd.len() > 80
                    || !clean_cmd
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
                {
                    return Err(DriverError::invalid_parameter(format!(
                        "Invalid MQTT command topic segment: '{command}'"
                    )));
                }
                let topic = format!("{}/{}", self.config.command_topic_prefix, clean_cmd);
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "mqtt.command_published",
                    Some(topic.clone()),
                    None,
                    serde_json::json!({ "topic": topic, "qos": self.config.qos, "payload": params }),
                );
                Ok(serde_json::json!({
                    "published_topic": topic,
                    "qos": self.config.qos,
                    "payload": params
                }))
            }
        }
    }

    fn poll_events(&mut self) -> Vec<DeviceEvent> {
        self.pending_events.drain(..).collect()
    }

    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!(self.tag_cache)
    }
}
