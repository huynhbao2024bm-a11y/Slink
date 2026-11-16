use crate::types::{
    DeviceDriver, DeviceEvent, DriverError, DriverSafetyState, DriverStatus, TagValue,
    is_safety_tag, push_bounded_event,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModbusTable {
    Coil,
    DiscreteInput,
    InputRegister,
    HoldingRegister,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModbusTagDefinition {
    pub name: String,
    pub table: ModbusTable,
    pub address: u16,
    #[serde(default)]
    pub bit_offset: Option<u8>,
    #[serde(default)]
    pub scale_milli: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModbusTcpConfig {
    pub host: String,
    pub port: u16,
    pub unit_id: u8,
    pub timeout_ms: u64,
    pub tags: Vec<ModbusTagDefinition>,
}

impl Default for ModbusTcpConfig {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port: 502,
            unit_id: 1,
            timeout_ms: 1000,
            tags: Vec::new(),
        }
    }
}

pub struct ModbusTcpDriver {
    id: String,
    config: ModbusTcpConfig,
    safety: DriverSafetyState,
    tag_cache: BTreeMap<String, TagValue>,
    pending_events: VecDeque<DeviceEvent>,
    event_seq: u64,
}

impl ModbusTcpDriver {
    pub fn new(id: impl Into<String>, config: ModbusTcpConfig) -> Self {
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

    pub fn build_read_holding_registers_pdu(start_addr: u16, quantity: u16) -> Vec<u8> {
        let mut pdu = Vec::with_capacity(5);
        pdu.push(0x03);
        pdu.extend_from_slice(&start_addr.to_be_bytes());
        pdu.extend_from_slice(&quantity.to_be_bytes());
        pdu
    }

    pub fn build_write_single_coil_pdu(addr: u16, value: bool) -> Vec<u8> {
        let mut pdu = Vec::with_capacity(5);
        pdu.push(0x05);
        pdu.extend_from_slice(&addr.to_be_bytes());
        pdu.extend_from_slice(if value { &[0xFF, 0x00] } else { &[0x00, 0x00] });
        pdu
    }

    pub fn build_write_single_register_pdu(addr: u16, value: u16) -> Vec<u8> {
        let mut pdu = Vec::with_capacity(5);
        pdu.push(0x06);
        pdu.extend_from_slice(&addr.to_be_bytes());
        pdu.extend_from_slice(&value.to_be_bytes());
        pdu
    }

    fn require_configured_writable_address(
        &self,
        table: ModbusTable,
        address: u16,
    ) -> Result<Option<String>, DriverError> {
        let found = self
            .config
            .tags
            .iter()
            .find(|t| t.table == table && t.address == address);
        match found {
            Some(def) => Ok(Some(def.name.clone())),
            None => Err(DriverError::invalid_parameter(format!(
                "Modbus address {address} is not configured in writable {:?} allowlist",
                table
            ))),
        }
    }
}

impl DeviceDriver for ModbusTcpDriver {
    fn id(&self) -> &str {
        &self.id
    }

    fn protocol(&self) -> &str {
        "industrial/modbus-tcp"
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
        if let Some(val) = self.tag_cache.get(tag) {
            return Ok(val.clone());
        }
        let tag_def = self
            .config
            .tags
            .iter()
            .find(|t| t.name == tag)
            .ok_or_else(|| DriverError::tag_not_found(tag))?;

        match tag_def.table {
            ModbusTable::Coil | ModbusTable::DiscreteInput => Ok(TagValue::Bool(false)),
            ModbusTable::InputRegister | ModbusTable::HoldingRegister => Ok(TagValue::Int(0)),
        }
    }

    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError> {
        if is_safety_tag(tag) {
            return Err(DriverError::interlock_open(
                "Safety interlock tags are read-only; use trip_estop / reset_estop commands.",
            ));
        }
        self.safety
            .check_operational(&self.id, &self.tag_cache, true)?;
        let tag_def = self
            .config
            .tags
            .iter()
            .find(|t| t.name == tag)
            .ok_or_else(|| DriverError::tag_not_found(tag))?
            .clone();

        match (tag_def.table, value) {
            (ModbusTable::Coil, TagValue::Bool(b)) => {
                let _pdu = Self::build_write_single_coil_pdu(tag_def.address, *b);
                self.tag_cache.insert(tag.to_string(), value.clone());
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "modbus.coil_written",
                    Some(tag.to_string()),
                    Some(value.clone()),
                    serde_json::json!({ "address": tag_def.address, "value": b }),
                );
                Ok(())
            }
            (ModbusTable::HoldingRegister, TagValue::Int(n)) => {
                let word = u16::try_from(*n).map_err(|_| {
                    DriverError::invalid_parameter(format!(
                        "HoldingRegister '{tag}' value {n} outside valid u16 range 0..=65535"
                    ))
                })?;
                let _pdu = Self::build_write_single_register_pdu(tag_def.address, word);
                self.tag_cache.insert(tag.to_string(), value.clone());
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "modbus.register_written",
                    Some(tag.to_string()),
                    Some(value.clone()),
                    serde_json::json!({ "address": tag_def.address, "value": word }),
                );
                Ok(())
            }
            _ => Err(DriverError::invalid_parameter(format!(
                "Tag '{tag}' table {:?} mismatch with value type",
                tag_def.table
            ))),
        }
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
            "write_coil" => {
                self.safety
                    .check_operational(&self.id, &self.tag_cache, true)?;
                let raw_addr = params
                    .get("address")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing coil address"))?;
                let address = u16::try_from(raw_addr).map_err(|_| {
                    DriverError::invalid_parameter("Coil address outside 0..=65535")
                })?;
                let tag_name =
                    self.require_configured_writable_address(ModbusTable::Coil, address)?;
                let value = params
                    .get("value")
                    .and_then(|v| v.as_bool())
                    .ok_or_else(|| {
                        DriverError::invalid_parameter("Missing coil value (boolean)")
                    })?;
                let _pdu = Self::build_write_single_coil_pdu(address, value);
                if let Some(ref t) = tag_name {
                    self.tag_cache.insert(t.clone(), TagValue::Bool(value));
                }
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "modbus.coil_written",
                    tag_name,
                    Some(TagValue::Bool(value)),
                    serde_json::json!({ "address": address, "value": value }),
                );
                Ok(serde_json::json!({ "address": address, "written": value }))
            }
            "write_register" => {
                self.safety
                    .check_operational(&self.id, &self.tag_cache, true)?;
                let raw_addr = params
                    .get("address")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing register address"))?;
                let address = u16::try_from(raw_addr).map_err(|_| {
                    DriverError::invalid_parameter("Register address outside 0..=65535")
                })?;
                let tag_name = self
                    .require_configured_writable_address(ModbusTable::HoldingRegister, address)?;
                let raw_val = params
                    .get("value")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| {
                        DriverError::invalid_parameter("Missing register value (u16)")
                    })?;
                let value = u16::try_from(raw_val).map_err(|_| {
                    DriverError::invalid_parameter("Register value outside 0..=65535")
                })?;
                let _pdu = Self::build_write_single_register_pdu(address, value);
                if let Some(ref t) = tag_name {
                    self.tag_cache
                        .insert(t.clone(), TagValue::Int(i64::from(value)));
                }
                push_bounded_event(
                    &mut self.pending_events,
                    &mut self.event_seq,
                    &self.id,
                    "modbus.register_written",
                    tag_name,
                    Some(TagValue::Int(i64::from(value))),
                    serde_json::json!({ "address": address, "value": value }),
                );
                Ok(serde_json::json!({ "address": address, "written": value }))
            }
            _ => Err(DriverError::invalid_parameter(format!(
                "Modbus command '{command}' unsupported"
            ))),
        }
    }

    fn poll_events(&mut self) -> Vec<DeviceEvent> {
        self.pending_events.drain(..).collect()
    }

    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!(self.tag_cache)
    }
}
