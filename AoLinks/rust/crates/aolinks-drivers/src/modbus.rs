use crate::types::{
    DeviceDriver, DeviceEvent, DriverError, DriverSafetyState, DriverStatus, TagValue,
    is_safety_tag, push_bounded_event,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ModbusTransportMode {
    #[default]
    Simulated,
    TcpLive,
}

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
    #[serde(default)]
    pub transport_mode: ModbusTransportMode,
    #[serde(skip)]
    pub allow_loopback: bool,
    pub tags: Vec<ModbusTagDefinition>,
}

impl Default for ModbusTcpConfig {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port: 502,
            unit_id: 1,
            timeout_ms: 1000,
            transport_mode: ModbusTransportMode::Simulated,
            allow_loopback: false,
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
    tx_seq: u16,
    offline_replay: bool,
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
            tx_seq: 0,
            offline_replay: false,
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

    /// Encodes a Modbus TCP MBAP ADU (`[tx_id:2][proto:2=0][len:2][unit_id:1][pdu...]`).
    pub fn build_mbap_frame(tx_id: u16, unit_id: u8, pdu: &[u8]) -> Result<Vec<u8>, DriverError> {
        if pdu.is_empty() || pdu.len() > 253 {
            return Err(DriverError::invalid_parameter(
                "Modbus PDU length must be within 1..=253 bytes",
            ));
        }
        let mbap_len = u16::try_from(1 + pdu.len())
            .map_err(|_| DriverError::invalid_parameter("Modbus MBAP length overflow"))?;
        let mut frame = Vec::with_capacity(7 + pdu.len());
        frame.extend_from_slice(&tx_id.to_be_bytes());
        frame.extend_from_slice(&0_u16.to_be_bytes());
        frame.extend_from_slice(&mbap_len.to_be_bytes());
        frame.push(unit_id);
        frame.extend_from_slice(pdu);
        Ok(frame)
    }

    /// Parses and validates a Modbus TCP MBAP response frame, returning the inner PDU slice.
    pub fn parse_mbap_response(
        frame: &[u8],
        expected_tx_id: u16,
        expected_unit_id: u8,
        expected_fn: u8,
    ) -> Result<Vec<u8>, DriverError> {
        if frame.len() < 8 {
            return Err(DriverError::connection_failed(
                "Truncated Modbus TCP response frame (< 8 bytes)",
            ));
        }
        let tx_id = u16::from_be_bytes([frame[0], frame[1]]);
        let proto_id = u16::from_be_bytes([frame[2], frame[3]]);
        let length = u16::from_be_bytes([frame[4], frame[5]]) as usize;
        let unit_id = frame[6];

        if tx_id != expected_tx_id {
            return Err(DriverError::connection_failed(format!(
                "Modbus TCP transaction ID mismatch (expected {expected_tx_id}, got {tx_id})"
            )));
        }
        if proto_id != 0 {
            return Err(DriverError::connection_failed(
                "Invalid Modbus TCP protocol identifier (expected 0)",
            ));
        }
        if unit_id != expected_unit_id {
            return Err(DriverError::connection_failed(format!(
                "Modbus unit ID mismatch (expected {expected_unit_id}, got {unit_id})"
            )));
        }
        if length < 2 || frame.len() < 6 + length {
            return Err(DriverError::connection_failed(
                "Malformed Modbus TCP MBAP payload length",
            ));
        }
        let pdu = &frame[7..6 + length];
        if pdu[0] == (expected_fn | 0x80) {
            let exc_code = pdu.get(1).copied().unwrap_or(0);
            return Err(DriverError::connection_failed(format!(
                "Modbus exception code 0x{exc_code:02X} for function 0x{expected_fn:02X}"
            )));
        }
        if pdu[0] != expected_fn {
            return Err(DriverError::connection_failed(format!(
                "Modbus function mismatch (expected 0x{expected_fn:02X}, got 0x{:02X})",
                pdu[0]
            )));
        }
        Ok(pdu.to_vec())
    }

    fn connect_live_stream(&self) -> Result<TcpStream, DriverError> {
        let timeout = Duration::from_millis(self.config.timeout_ms.clamp(100, 10_000));
        let addr_str = format!("{}:{}", self.config.host, self.config.port);
        let sock_addr = addr_str
            .to_socket_addrs()
            .map_err(|e| DriverError::connection_failed(format!("DNS resolve failed: {e}")))?
            .next()
            .ok_or_else(|| DriverError::connection_failed("No resolved socket address"))?;
        if !self.config.allow_loopback && !crate::manager::is_allowed_resolved_ip(sock_addr.ip()) {
            return Err(DriverError::invalid_parameter(format!(
                "Modbus TCP resolved address {} violates SSRF network policy",
                sock_addr.ip()
            )));
        }
        let stream = TcpStream::connect_timeout(&sock_addr, timeout).map_err(|e| {
            DriverError::connection_failed(format!("Modbus TCP connect failed: {e}"))
        })?;
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(timeout));
        Ok(stream)
    }

    fn execute_mbap_pdu(&mut self, pdu: &[u8]) -> Result<Option<Vec<u8>>, DriverError> {
        if self.config.transport_mode == ModbusTransportMode::Simulated || self.offline_replay {
            return Ok(None);
        }
        self.tx_seq = self.tx_seq.wrapping_add(1).max(1);
        let tx_id = self.tx_seq;
        let frame = Self::build_mbap_frame(tx_id, self.config.unit_id, pdu)?;
        let mut stream = self.connect_live_stream()?;
        stream
            .write_all(&frame)
            .map_err(|e| DriverError::connection_failed(format!("Modbus TCP write failed: {e}")))?;

        let mut header = [0_u8; 7];
        stream
            .read_exact(&mut header)
            .map_err(|e| DriverError::timeout(format!("Modbus TCP header read failed: {e}")))?;
        let mbap_len = u16::from_be_bytes([header[4], header[5]]) as usize;
        if !(2..=254).contains(&mbap_len) {
            return Err(DriverError::connection_failed(
                "Modbus TCP response MBAP length out of bounds",
            ));
        }
        let mut full = Vec::with_capacity(6 + mbap_len);
        full.extend_from_slice(&header);
        let remaining = mbap_len - 1;
        let mut rest = vec![0_u8; remaining];
        stream
            .read_exact(&mut rest)
            .map_err(|e| DriverError::timeout(format!("Modbus TCP body read failed: {e}")))?;
        full.extend_from_slice(&rest);
        let resp_pdu = Self::parse_mbap_response(&full, tx_id, self.config.unit_id, pdu[0])?;
        Ok(Some(resp_pdu))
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
            Some(def) if is_safety_tag(&def.name) => Err(DriverError::interlock_open(
                "Modbus safety interlock tags are read-only and cannot be written",
            )),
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

    fn set_offline_replay(&mut self, replaying: bool) {
        self.offline_replay = replaying;
    }

    fn connect(&mut self) -> Result<(), DriverError> {
        if self.safety.effective_status(&self.tag_cache) == DriverStatus::EmergencyStopped {
            return Err(DriverError::emergency_stop_active());
        }
        if self.config.transport_mode == ModbusTransportMode::TcpLive && !self.offline_replay {
            let _ = self.connect_live_stream()?;
        }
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
                let pdu = Self::build_write_single_coil_pdu(tag_def.address, *b);
                self.execute_mbap_pdu(&pdu)?;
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
                let pdu = Self::build_write_single_register_pdu(tag_def.address, word);
                self.execute_mbap_pdu(&pdu)?;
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
            "reset_estop" => Err(DriverError::interlock_open(
                "Hardware E-Stop on Modbus PLC must be reset via certified physical safety relay.",
            )),
            "open_safety_door" => {
                self.tag_cache
                    .insert("safety.door_open".to_string(), TagValue::Bool(true));
                Ok(serde_json::json!({ "door_open": true }))
            }
            "close_safety_door" => Err(DriverError::interlock_open(
                "Physical Modbus safety door interlock cannot be cleared via software command.",
            )),
            "poll_holding_registers" => {
                self.safety
                    .check_operational(&self.id, &self.tag_cache, true)?;
                let raw_addr = params
                    .get("address")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing start address"))?;
                let start_addr = u16::try_from(raw_addr).map_err(|_| {
                    DriverError::invalid_parameter("Register address outside 0..=65535")
                })?;
                let qty_raw = params.get("quantity").and_then(|v| v.as_u64()).unwrap_or(1);
                if !(1..=64).contains(&qty_raw) {
                    return Err(DriverError::invalid_parameter(
                        "Modbus poll quantity must be within 1..=64",
                    ));
                }
                let quantity = qty_raw as u16;
                let pdu = Self::build_read_holding_registers_pdu(start_addr, quantity);
                let registers: Vec<u16> = if let Some(resp_pdu) = self.execute_mbap_pdu(&pdu)? {
                    let expected_bytes = usize::from(quantity) * 2;
                    if resp_pdu.len() < 2 + expected_bytes
                        || usize::from(resp_pdu[1]) != expected_bytes
                    {
                        return Err(DriverError::connection_failed(
                            "Modbus 0x03 response byte count mismatch",
                        ));
                    }
                    let mut out = Vec::with_capacity(usize::from(quantity));
                    for idx in 0..usize::from(quantity) {
                        let base = 2 + idx * 2;
                        out.push(u16::from_be_bytes([resp_pdu[base], resp_pdu[base + 1]]));
                    }
                    out
                } else {
                    (0..quantity)
                        .map(|offset| {
                            let target_addr = start_addr.saturating_add(offset);
                            self.config
                                .tags
                                .iter()
                                .find(|t| {
                                    t.table == ModbusTable::HoldingRegister
                                        && t.address == target_addr
                                })
                                .and_then(|t| self.tag_cache.get(&t.name))
                                .and_then(TagValue::as_int)
                                .and_then(|v| u16::try_from(v).ok())
                                .unwrap_or(0)
                        })
                        .collect()
                };
                for (offset, &val) in registers.iter().enumerate() {
                    let target_addr = start_addr.saturating_add(offset as u16);
                    if let Some(tag_def) = self.config.tags.iter().find(|t| {
                        t.table == ModbusTable::HoldingRegister
                            && t.address == target_addr
                            && !is_safety_tag(&t.name)
                    }) {
                        self.tag_cache
                            .insert(tag_def.name.clone(), TagValue::Int(i64::from(val)));
                    }
                }
                Ok(serde_json::json!({
                    "address": start_addr,
                    "quantity": quantity,
                    "registers": registers,
                    "transportMode": self.config.transport_mode,
                }))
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
                let pdu = Self::build_write_single_coil_pdu(address, value);
                self.execute_mbap_pdu(&pdu)?;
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
                let pdu = Self::build_write_single_register_pdu(address, value);
                self.execute_mbap_pdu(&pdu)?;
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
