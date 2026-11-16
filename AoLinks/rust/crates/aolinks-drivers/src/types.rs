use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_PENDING_EVENTS_PER_DRIVER: usize = 500;
pub const MAX_DYNAMIC_TAGS: usize = 256;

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

    pub fn not_connected(driver_id: &str) -> Self {
        Self::new(
            "driver_disconnected",
            format!(
                "Driver '{driver_id}' is disconnected. Connect before issuing commands or writes."
            ),
        )
    }

    pub fn tag_not_found(tag: &str) -> Self {
        Self::new(
            "tag_not_found",
            format!("Tag '{tag}' does not exist on device"),
        )
    }

    pub fn emergency_stop_active() -> Self {
        Self::new(
            "emergency_stop_active",
            "Hardware emergency stop or safety interlock is triggered. Movement prohibited.",
        )
    }

    pub fn interlock_open(msg: impl Into<String>) -> Self {
        Self::new("interlock_open", msg)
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
    fn set_offline_replay(&mut self, _replaying: bool) {}
    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!({})
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

pub fn is_safety_tag(tag: &str) -> bool {
    matches!(tag, "safety.estop_active" | "safety.door_open") || tag.starts_with("safety.")
}

pub fn valid_tag_key(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 80
        && tag
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'))
}

pub fn push_bounded_event(
    queue: &mut VecDeque<DeviceEvent>,
    seq: &mut u64,
    device_id: &str,
    event_type: &str,
    tag: Option<String>,
    value: Option<TagValue>,
    payload: serde_json::Value,
) {
    *seq = seq.saturating_add(1);
    while queue.len() >= MAX_PENDING_EVENTS_PER_DRIVER {
        queue.pop_front();
    }
    queue.push_back(DeviceEvent {
        id: format!("{device_id}-evt-{:06}", *seq),
        device_id: device_id.to_string(),
        event_type: event_type.to_string(),
        tag,
        value,
        payload,
        timestamp_ms: now_ms(),
    });
}

/// Shared safety & connection state enforced uniformly across all drivers.
pub struct DriverSafetyState {
    pub status: DriverStatus,
    connected_before_estop: bool,
}

impl DriverSafetyState {
    pub fn new(initial_status: DriverStatus) -> Self {
        Self {
            connected_before_estop: matches!(initial_status, DriverStatus::Connected),
            status: initial_status,
        }
    }

    pub fn effective_status(&self, tags: &BTreeMap<String, TagValue>) -> DriverStatus {
        if matches!(tags.get("safety.estop_active"), Some(TagValue::Bool(true)))
            || matches!(self.status, DriverStatus::EmergencyStopped)
        {
            DriverStatus::EmergencyStopped
        } else {
            self.status.clone()
        }
    }

    pub fn connect(&mut self, tags: &BTreeMap<String, TagValue>) -> Result<(), DriverError> {
        if self.effective_status(tags) == DriverStatus::EmergencyStopped {
            return Err(DriverError::emergency_stop_active());
        }
        self.status = DriverStatus::Connected;
        self.connected_before_estop = true;
        Ok(())
    }

    pub fn disconnect(&mut self, tags: &BTreeMap<String, TagValue>) -> Result<(), DriverError> {
        if self.effective_status(tags) == DriverStatus::EmergencyStopped {
            self.connected_before_estop = false;
            return Ok(());
        }
        self.status = DriverStatus::Disconnected;
        self.connected_before_estop = false;
        Ok(())
    }

    pub fn check_operational(
        &self,
        driver_id: &str,
        tags: &BTreeMap<String, TagValue>,
        require_connected: bool,
    ) -> Result<(), DriverError> {
        if self.effective_status(tags) == DriverStatus::EmergencyStopped {
            return Err(DriverError::emergency_stop_active());
        }
        if matches!(tags.get("safety.door_open"), Some(TagValue::Bool(true))) {
            return Err(DriverError::interlock_open(
                "Safety door interlock is open. Mechanical movement inhibited.",
            ));
        }
        if require_connected && !matches!(self.status, DriverStatus::Connected) {
            return Err(DriverError::not_connected(driver_id));
        }
        Ok(())
    }

    pub fn trip_estop(
        &mut self,
        driver_id: &str,
        tags: &mut BTreeMap<String, TagValue>,
        queue: &mut VecDeque<DeviceEvent>,
        seq: &mut u64,
    ) {
        if !matches!(self.status, DriverStatus::EmergencyStopped) {
            self.connected_before_estop = matches!(self.status, DriverStatus::Connected);
        }
        tags.insert("safety.estop_active".to_string(), TagValue::Bool(true));
        self.status = DriverStatus::EmergencyStopped;
        push_bounded_event(
            queue,
            seq,
            driver_id,
            "safety.estop_tripped",
            Some("safety.estop_active".to_string()),
            Some(TagValue::Bool(true)),
            serde_json::json!({ "emergency_stop": true }),
        );
    }

    pub fn reset_estop(
        &mut self,
        driver_id: &str,
        tags: &mut BTreeMap<String, TagValue>,
        queue: &mut VecDeque<DeviceEvent>,
        seq: &mut u64,
    ) -> Result<DriverStatus, DriverError> {
        if matches!(tags.get("safety.door_open"), Some(TagValue::Bool(true))) {
            return Err(DriverError::interlock_open(
                "Cannot reset E-Stop while safety door interlock is open.",
            ));
        }
        tags.insert("safety.estop_active".to_string(), TagValue::Bool(false));
        self.status = if self.connected_before_estop {
            DriverStatus::Connected
        } else {
            DriverStatus::Disconnected
        };
        push_bounded_event(
            queue,
            seq,
            driver_id,
            "safety.estop_reset",
            Some("safety.estop_active".to_string()),
            Some(TagValue::Bool(false)),
            serde_json::json!({ "emergency_stop": false, "status": self.status }),
        );
        Ok(self.status.clone())
    }
}
