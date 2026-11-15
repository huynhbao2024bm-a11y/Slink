use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value")]
pub enum TagValue {
    Bool(bool),
    Int(i64),
    Float(f64),
    String(String),
    Bytes(Vec<u8>),
}

impl TagValue {
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(b) => Some(*b),
            _ => None,
        }
    }

    pub fn as_int(&self) -> Option<i64> {
        match self {
            Self::Int(i) => Some(*i),
            _ => None,
        }
    }

    pub fn as_float(&self) -> Option<f64> {
        match self {
            Self::Float(f) => Some(*f),
            Self::Int(i) => Some(*i as f64),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(s) => Some(s.as_str()),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DriverStatus {
    Disconnected,
    Connecting,
    Connected,
    Degraded(String),
    Error(String),
    EmergencyStopped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DriverError {
    pub code: String,
    pub message: String,
}

impl DriverError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn connection_failed(msg: impl Into<String>) -> Self {
        Self::new("connection_failed", msg)
    }

    pub fn timeout(msg: impl Into<String>) -> Self {
        Self::new("timeout", msg)
    }

    pub fn tag_not_found(tag: &str) -> Self {
        Self::new("tag_not_found", format!("Tag '{tag}' does not exist on device"))
    }

    pub fn emergency_stop_active() -> Self {
        Self::new(
            "emergency_stop_active",
            "Hardware emergency stop or safety interlock is triggered. Movement prohibited.",
        )
    }

    pub fn invalid_parameter(msg: impl Into<String>) -> Self {
        Self::new("invalid_parameter", msg)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeviceEvent {
    pub id: String,
    pub device_id: String,
    pub event_type: String,
    pub tag: Option<String>,
    pub value: Option<TagValue>,
    pub payload: serde_json::Value,
    pub timestamp_ms: u64,
}

pub trait DeviceDriver: Send + Sync {
    fn id(&self) -> &str;
    fn protocol(&self) -> &str;
    fn status(&self) -> DriverStatus;
    fn connect(&mut self) -> Result<(), DriverError>;
    fn disconnect(&mut self) -> Result<(), DriverError>;
    fn read_tag(&self, tag: &str) -> Result<TagValue, DriverError>;
    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError>;
    fn execute_command(
        &mut self,
        command: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, DriverError>;
    fn poll_events(&mut self) -> Vec<DeviceEvent>;
    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!({})
    }
}
