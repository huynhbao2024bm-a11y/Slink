use crate::types::{DeviceDriver, DeviceEvent, DriverError, DriverStatus, TagValue};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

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

pub struct MqttDriver {
    id: String,
    config: MqttDriverConfig,
    status: DriverStatus,
    tag_cache: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
}

impl MqttDriver {
    pub fn new(id: impl Into<String>, config: MqttDriverConfig) -> Self {
        Self {
            id: id.into(),
            config,
            status: DriverStatus::Disconnected,
            tag_cache: BTreeMap::new(),
            pending_events: VecDeque::new(),
        }
    }

    pub fn handle_incoming_telemetry(&mut self, topic: &str, payload_json: &serde_json::Value) {
        let tag = topic
            .strip_prefix(&format!("{}/", self.config.telemetry_topic_prefix))
            .unwrap_or(topic)
            .to_string();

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
        let timestamp = now_ms();
        self.pending_events.push_back(DeviceEvent {
            id: format!("{}-{timestamp}", self.id),
            device_id: self.id.clone(),
            event_type: "mqtt.telemetry_received".to_string(),
            tag: Some(tag),
            value: Some(val),
            payload: payload_json.clone(),
            timestamp_ms: timestamp,
        });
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
        self.status.clone()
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
        self.tag_cache
            .get(tag)
            .cloned()
            .ok_or_else(|| DriverError::tag_not_found(tag))
    }

    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError> {
        self.tag_cache.insert(tag.to_string(), value.clone());
        Ok(())
    }

    fn execute_command(
        &mut self,
        command: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, DriverError> {
        let topic = format!("{}/{}", self.config.command_topic_prefix, command);
        Ok(serde_json::json!({
            "published_topic": topic,
            "qos": self.config.qos,
            "payload": params
        }))
    }

    fn poll_events(&mut self) -> Vec<DeviceEvent> {
        self.pending_events.drain(..).collect()
    }

    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!(self.tag_cache)
    }
}
