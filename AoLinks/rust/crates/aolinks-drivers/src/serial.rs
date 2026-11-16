use crate::types::{
    DeviceDriver, DeviceEvent, DriverError, DriverSafetyState, DriverStatus, TagValue,
    is_safety_tag, push_bounded_event,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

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
    pub port_name: String,
    pub baud_rate: u32,
    pub data_bits: u8,
    pub stop_bits: u8,
    pub parity: String,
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

pub fn valid_serial_port_name(port_name: &str) -> bool {
    let trimmed = port_name.trim();
    if let Some(num) = trimmed
        .strip_prefix("COM")
        .or_else(|| trimmed.strip_prefix("com"))
    {
        return !num.is_empty()
            && num.len() <= 3
            && num.chars().all(|c| c.is_ascii_digit())
            && num != "0";
    }
    for prefix in ["/dev/ttyUSB", "/dev/ttyACM", "/dev/ttyAMA", "/dev/ttyS"] {
        if let Some(num) = trimmed.strip_prefix(prefix) {
            return !num.is_empty() && num.len() <= 3 && num.chars().all(|c| c.is_ascii_digit());
        }
    }
    false
}

pub struct SerialDriver {
    id: String,
    config: SerialPortConfig,
    safety: DriverSafetyState,
    tags: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
    event_seq: u64,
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
        tags.insert("safety.estop_active".to_string(), TagValue::Bool(false));
        tags.insert("safety.door_open".to_string(), TagValue::Bool(false));

        Self {
            id: id.into(),
            config,
            safety: DriverSafetyState::new(DriverStatus::Disconnected),
            tags,
            pending_events: VecDeque::new(),
            event_seq: 0,
        }
    }

    /// Parses ASCII scale weight frame into exact integer grams without floating-point arithmetic.
    pub fn parse_scale_ascii_frame(frame: &str) -> Option<(i64, bool)> {
        let clean = frame.trim();
        if clean.is_empty() {
            return None;
        }
        let upper = clean.to_ascii_uppercase();
        let has_us_token = upper
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|tok| tok == "US");
        let stable = !has_us_token && !clean.contains('?');

        // Match number immediately followed by an explicit weight unit (`kg` or `g`), skipping prefixes like `CH1:`
        let bytes = upper.as_bytes();
        let mut cursor = 0;
        while cursor < bytes.len() {
            let b = bytes[cursor];
            let is_signed_num = (b == b'+' || b == b'-')
                && cursor + 1 < bytes.len()
                && bytes[cursor + 1].is_ascii_digit();
            if !(b.is_ascii_digit() || is_signed_num) {
                cursor += 1;
                continue;
            }

            let start = cursor;
            let negative = b == b'-';
            if b == b'+' || b == b'-' {
                cursor += 1;
            }
            let mut int_part: i128 = 0;
            let mut overflowed = false;
            while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                match int_part
                    .checked_mul(10)
                    .and_then(|v| v.checked_add(i128::from(bytes[cursor] - b'0')))
                {
                    Some(v) => int_part = v,
                    None => {
                        overflowed = true;
                        break;
                    }
                }
                cursor += 1;
            }
            if overflowed {
                cursor = start + 1;
                continue;
            }

            let mut frac_millis: i128 = 0;
            let mut frac_digits: u32 = 0;
            let mut round_up_digit = 0_u8;
            if cursor < bytes.len() && bytes[cursor] == b'.' {
                cursor += 1;
                while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                    let d = bytes[cursor] - b'0';
                    if frac_digits < 3 {
                        let mult = match frac_digits {
                            0 => 100,
                            1 => 10,
                            _ => 1,
                        };
                        frac_millis += i128::from(d) * mult;
                    } else if frac_digits == 3 {
                        round_up_digit = d;
                    }
                    frac_digits += 1;
                    cursor += 1;
                }
            }

            let tail = upper[cursor..].trim_start();
            let unit_is_kg = if let Some(rest) = tail.strip_prefix("KG") {
                !rest.starts_with(|c: char| c.is_ascii_alphabetic())
            } else {
                tail.starts_with("(KG)")
            };
            let unit_is_g = if !unit_is_kg && let Some(rest) = tail.strip_prefix('G') {
                !rest.starts_with(|c: char| c.is_ascii_alphabetic())
            } else {
                !unit_is_kg && tail.starts_with("(G)")
            };
            if !unit_is_kg && !unit_is_g {
                cursor += 1;
                continue;
            }

            let magnitude = if unit_is_g {
                let extra = if frac_millis >= 500 { 1 } else { 0 };
                int_part.checked_add(extra)?
            } else {
                let extra = if round_up_digit >= 5 { 1 } else { 0 };
                int_part
                    .checked_mul(1000)?
                    .checked_add(frac_millis + extra)?
            };
            let signed = if negative { -magnitude } else { magnitude };
            return i64::try_from(signed).ok().map(|g| (g, stable));
        }

        None
    }

    pub fn feed_raw_line(&mut self, line: &str) {
        match self.config.profile {
            SerialDeviceProfile::ElectronicScale => {
                if let Some((grams, stable)) = Self::parse_scale_ascii_frame(line) {
                    self.tags
                        .insert("weight_grams".to_string(), TagValue::Int(grams));
                    self.tags
                        .insert("stable".to_string(), TagValue::Bool(stable));
                    push_bounded_event(
                        &mut self.pending_events,
                        &mut self.event_seq,
                        &self.id,
                        "scale.reading",
                        Some("weight_grams".to_string()),
                        Some(TagValue::Int(grams)),
                        serde_json::json!({ "weight_grams": grams, "stable": stable }),
                    );
                }
            }
            SerialDeviceProfile::BarcodeScanner => {
                let barcode = line.trim().to_string();
                if !barcode.is_empty() && barcode.len() <= 256 {
                    self.tags.insert(
                        "last_barcode".to_string(),
                        TagValue::String(barcode.clone()),
                    );
                    push_bounded_event(
                        &mut self.pending_events,
                        &mut self.event_seq,
                        &self.id,
                        "barcode.scanned",
                        Some("last_barcode".to_string()),
                        Some(TagValue::String(barcode.clone())),
                        serde_json::json!({ "barcode": barcode }),
                    );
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
        let Some(existing) = self.tags.get(tag) else {
            return Err(DriverError::tag_not_found(tag));
        };
        let type_matches = matches!(
            (existing, value),
            (TagValue::Bool(_), TagValue::Bool(_))
                | (TagValue::Int(_), TagValue::Int(_))
                | (TagValue::String(_), TagValue::String(_))
        );
        if !type_matches {
            return Err(DriverError::invalid_parameter(format!(
                "Tag '{tag}' value type mismatch"
            )));
        }

        self.tags.insert(tag.to_string(), value.clone());
        push_bounded_event(
            &mut self.pending_events,
            &mut self.event_seq,
            &self.id,
            "tag.written",
            Some(tag.to_string()),
            Some(value.clone()),
            serde_json::json!({ "tag": tag, "value": value }),
        );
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
                    &mut self.tags,
                    &mut self.pending_events,
                    &mut self.event_seq,
                );
                Ok(serde_json::json!({ "estop_active": true }))
            }
            "reset_estop" => Err(DriverError::interlock_open(
                "Hardware E-Stop on serial device must be reset via certified physical safety relay.",
            )),
            "open_safety_door" => {
                self.tags
                    .insert("safety.door_open".to_string(), TagValue::Bool(true));
                Ok(serde_json::json!({ "door_open": true }))
            }
            "close_safety_door" => Err(DriverError::interlock_open(
                "Physical serial safety door interlock cannot be cleared via software command.",
            )),
            "tare_scale" => {
                self.safety.check_operational(&self.id, &self.tags, true)?;
                if self.config.profile != SerialDeviceProfile::ElectronicScale {
                    return Err(DriverError::invalid_parameter(
                        "tare_scale is only supported on ElectronicScale profile",
                    ));
                }
                self.tags
                    .insert("weight_grams".to_string(), TagValue::Int(0));
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "scale.tared",
                    Some("weight_grams".to_string()),
                    Some(TagValue::Int(0)),
                    serde_json::json!({ "weight_grams": 0 }),
                );
                Ok(serde_json::json!({ "command": "tare", "status": "ok", "weight_grams": 0 }))
            }
            "trigger_relay" => {
                self.safety.check_operational(&self.id, &self.tags, true)?;
                if self.config.profile != SerialDeviceProfile::RelayBoard {
                    return Err(DriverError::invalid_parameter(
                        "trigger_relay is only supported on RelayBoard profile",
                    ));
                }
                let relay = params
                    .get("relay")
                    .and_then(|v| v.as_str())
                    .unwrap_or("relay_1");
                if !matches!(relay, "relay_1" | "relay_2") {
                    return Err(DriverError::invalid_parameter(format!(
                        "Unknown relay '{relay}'; expected 'relay_1' or 'relay_2'"
                    )));
                }
                let state = params
                    .get("state")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                self.tags.insert(relay.to_string(), TagValue::Bool(state));
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "serial.relay_changed",
                    Some(relay.to_string()),
                    Some(TagValue::Bool(state)),
                    serde_json::json!({ "relay": relay, "state": state }),
                );
                Ok(serde_json::json!({ "relay": relay, "state": state }))
            }
            "ingest_frame" => {
                self.safety.check_operational(&self.id, &self.tags, true)?;
                let raw = params
                    .get("frame")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing ASCII serial frame"))?;
                if raw.is_empty() || raw.len() > 512 || raw.contains('\0') {
                    return Err(DriverError::invalid_parameter(
                        "Serial ASCII frame must be 1..=512 non-null bytes",
                    ));
                }
                match self.config.profile {
                    SerialDeviceProfile::ElectronicScale => {
                        let (weight_grams, stable) = Self::parse_scale_ascii_frame(raw)
                            .ok_or_else(|| {
                                DriverError::invalid_parameter(
                                    "Invalid ASCII scale weight frame (expected kg or g reading)",
                                )
                            })?;
                        self.tags
                            .insert("weight_grams".to_string(), TagValue::Int(weight_grams));
                        self.tags
                            .insert("stable".to_string(), TagValue::Bool(stable));
                        push_bounded_event(
                            &mut self.pending_events,
                            &mut self.event_seq,
                            &self.id,
                            "scale.weight_measured",
                            Some("weight_grams".to_string()),
                            Some(TagValue::Int(weight_grams)),
                            serde_json::json!({
                                "weight_grams": weight_grams,
                                "stable": stable
                            }),
                        );
                        Ok(serde_json::json!({
                            "profile": "electronic_scale",
                            "weight_grams": weight_grams,
                            "stable": stable
                        }))
                    }
                    SerialDeviceProfile::BarcodeScanner => {
                        let clean = raw.trim();
                        if clean.is_empty()
                            || clean.len() > 128
                            || !clean.chars().all(|c| c.is_ascii_graphic() || c == ' ')
                        {
                            return Err(DriverError::invalid_parameter(
                                "Barcode serial frame contains unsupported control characters",
                            ));
                        }
                        let val = TagValue::String(clean.to_string());
                        self.tags.insert("last_barcode".to_string(), val.clone());
                        push_bounded_event(
                            &mut self.pending_events,
                            &mut self.event_seq,
                            &self.id,
                            "barcode.scanned",
                            Some("last_barcode".to_string()),
                            Some(val),
                            serde_json::json!({ "barcode": clean }),
                        );
                        Ok(serde_json::json!({
                            "profile": "barcode_scanner",
                            "barcode": clean
                        }))
                    }
                    SerialDeviceProfile::GenericAscii | SerialDeviceProfile::RelayBoard => {
                        let clean = raw.trim();
                        if clean.is_empty()
                            || clean.len() > 256
                            || clean.chars().any(char::is_control)
                        {
                            return Err(DriverError::invalid_parameter(
                                "Serial frame must contain printable non-control characters (1..=256)",
                            ));
                        }
                        let val = TagValue::String(clean.to_string());
                        self.tags.insert("last_frame".to_string(), val.clone());
                        push_bounded_event(
                            &mut self.pending_events,
                            &mut self.event_seq,
                            &self.id,
                            "serial.frame_received",
                            Some("last_frame".to_string()),
                            Some(val),
                            serde_json::json!({ "frame": clean }),
                        );
                        Ok(serde_json::json!({
                            "profile": "ascii",
                            "frame": clean
                        }))
                    }
                }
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
