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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SerialDeviceProfile {
    ElectronicScale,
    BarcodeScanner,
    RelayBoard,
    GenericAscii,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SerialPortConfig {
    pub port_name: String, // e.g. "COM3" on Windows or "/dev/ttyUSB0" on Linux
    pub baud_rate: u32,    // e.g. 9600, 115200
    pub data_bits: u8,     // 7 or 8
    pub stop_bits: u8,     // 1 or 2
    pub parity: String,    // "None", "Even", "Odd"
    pub profile: SerialDeviceProfile,
}

impl Default for SerialPortConfig {
    fn default() -> Self {
        Self {
            port_name: "COM1".to_string(),
            baud_rate: 9600,
            data_bits: 8,
            stop_bits: 1,
            parity: "None".to_string(),
            profile: SerialDeviceProfile::ElectronicScale,
        }
    }
}

pub struct SerialDriver {
    id: String,
    config: SerialPortConfig,
    status: DriverStatus,
    tags: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
}

impl SerialDriver {
    pub fn new(id: impl Into<String>, config: SerialPortConfig) -> Self {
        let mut tags = BTreeMap::new();
        match config.profile {
            SerialDeviceProfile::ElectronicScale => {
                tags.insert("weight_grams".to_string(), TagValue::Int(0));
                tags.insert("stable".to_string(), TagValue::Bool(true));
            }
            SerialDeviceProfile::BarcodeScanner => {
                tags.insert("last_barcode".to_string(), TagValue::String(String::new()));
            }
            SerialDeviceProfile::RelayBoard => {
                tags.insert("relay_1".to_string(), TagValue::Bool(false));
                tags.insert("relay_2".to_string(), TagValue::Bool(false));
            }
            SerialDeviceProfile::GenericAscii => {}
        }

        Self {
            id: id.into(),
            config,
            status: DriverStatus::Disconnected,
            tags,
            pending_events: VecDeque::new(),
        }
    }

    pub fn parse_scale_ascii_frame(frame: &str) -> Option<(i64, bool)> {
        // Common indicator pattern e.g. "ST,GS,+0012.50kg" or "=0012.50(kg)"
        let clean = frame.trim();
        let stable = !clean.contains("US") && !clean.contains("?");
        // Find numeric portion
        let num_str: String = clean
            .chars()
            .filter(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
            .collect();
        let parsed_float: f64 = num_str.parse().ok()?;
        // Convert to integer grams
        let grams = (parsed_float * 1000.0).round() as i64;
        Some((grams, stable))
    }

    pub fn feed_raw_line(&mut self, line: &str) {
        match self.config.profile {
            SerialDeviceProfile::ElectronicScale => {
                if let Some((grams, stable)) = Self::parse_scale_ascii_frame(line) {
                    self.tags.insert("weight_grams".to_string(), TagValue::Int(grams));
                    self.tags.insert("stable".to_string(), TagValue::Bool(stable));
                    let timestamp = now_ms();
                    self.pending_events.push_back(DeviceEvent {
                        id: format!("{}-{timestamp}", self.id),
                        device_id: self.id.clone(),
                        event_type: "scale.reading".to_string(),
                        tag: Some("weight_grams".to_string()),
                        value: Some(TagValue::Int(grams)),
                        payload: serde_json::json!({ "weight_grams": grams, "stable": stable }),
                        timestamp_ms: timestamp,
                    });
                }
            }
            SerialDeviceProfile::BarcodeScanner => {
                let barcode = line.trim().to_string();
                if !barcode.is_empty() {
                    self.tags
                        .insert("last_barcode".to_string(), TagValue::String(barcode.clone()));
                    let timestamp = now_ms();
                    self.pending_events.push_back(DeviceEvent {
                        id: format!("{}-{timestamp}", self.id),
                        device_id: self.id.clone(),
                        event_type: "barcode.scanned".to_string(),
                        tag: Some("last_barcode".to_string()),
                        value: Some(TagValue::String(barcode.clone())),
                        payload: serde_json::json!({ "barcode": barcode }),
                        timestamp_ms: timestamp,
                    });
                }
            }
            _ => {}
        }
    }
}

impl DeviceDriver for SerialDriver {
    fn id(&self) -> &str {
        &self.id
    }

    fn protocol(&self) -> &str {
        "hardware/serial-rs485"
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
        self.tags
            .get(tag)
            .cloned()
            .ok_or_else(|| DriverError::tag_not_found(tag))
    }

    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError> {
        self.tags.insert(tag.to_string(), value.clone());
        Ok(())
    }

    fn execute_command(
        &mut self,
        command: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, DriverError> {
        match command {
            "tare_scale" => {
                self.tags.insert("weight_grams".to_string(), TagValue::Int(0));
                Ok(serde_json::json!({ "command": "tare", "status": "ok" }))
            }
            "trigger_relay" => {
                let relay = params
                    .get("relay")
                    .and_then(|v| v.as_str())
                    .unwrap_or("relay_1");
                let state = params.get("state").and_then(|v| v.as_bool()).unwrap_or(true);
                self.tags.insert(relay.to_string(), TagValue::Bool(state));
                Ok(serde_json::json!({ "relay": relay, "state": state }))
            }
            _ => Err(DriverError::invalid_parameter(format!(
                "Unsupported serial command: {command}"
            ))),
        }
    }

    fn poll_events(&mut self) -> Vec<DeviceEvent> {
        self.pending_events.drain(..).collect()
    }

    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!(self.tags)
    }
}
