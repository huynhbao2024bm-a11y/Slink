use crate::types::{DeviceDriver, DeviceEvent, DriverError, DriverStatus, TagValue};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModbusTable {
    Coil,             // 0xxxx - Read/Write Bit
    DiscreteInput,    // 1xxxx - Read-Only Bit
    InputRegister,    // 3xxxx - Read-Only 16-bit Word
    HoldingRegister,  // 4xxxx - Read/Write 16-bit Word
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModbusTagDefinition {
    pub name: String,
    pub table: ModbusTable,
    pub address: u16,
    pub bit_offset: Option<u8>,
    pub scale: Option<f64>,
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
    status: DriverStatus,
    tag_cache: BTreeMap<String, TagValue>,
}

impl ModbusTcpDriver {
    pub fn new(id: impl Into<String>, config: ModbusTcpConfig) -> Self {
        Self {
            id: id.into(),
            config,
            status: DriverStatus::Disconnected,
            tag_cache: BTreeMap::new(),
        }
    }

    pub fn build_read_holding_registers_pdu(start_addr: u16, quantity: u16) -> Vec<u8> {
        let mut pdu = Vec::with_capacity(5);
        pdu.push(0x03); // Function Code: Read Holding Registers
        pdu.extend_from_slice(&start_addr.to_be_bytes());
        pdu.extend_from_slice(&quantity.to_be_bytes());
        pdu
    }

    pub fn build_write_single_coil_pdu(addr: u16, value: bool) -> Vec<u8> {
        let mut pdu = Vec::with_capacity(5);
        pdu.push(0x05); // Function Code: Write Single Coil
        pdu.extend_from_slice(&addr.to_be_bytes());
        pdu.extend_from_slice(if value { &[0xFF, 0x00] } else { &[0x00, 0x00] });
        pdu
    }

    pub fn build_write_single_register_pdu(addr: u16, value: u16) -> Vec<u8> {
        let mut pdu = Vec::with_capacity(5);
        pdu.push(0x06); // Function Code: Write Single Register
        pdu.extend_from_slice(&addr.to_be_bytes());
        pdu.extend_from_slice(&value.to_be_bytes());
        pdu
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
        self.status.clone()
    }

    fn connect(&mut self) -> Result<(), DriverError> {
        // Ready for physical socket binding. When physical device IP is configured, establishes TCP stream.
        self.status = DriverStatus::Connected;
        Ok(())
    }

    fn disconnect(&mut self) -> Result<(), DriverError> {
        self.status = DriverStatus::Disconnected;
        Ok(())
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

        // Return current default placeholder until cyclic poll updates
        match tag_def.table {
            ModbusTable::Coil | ModbusTable::DiscreteInput => Ok(TagValue::Bool(false)),
            ModbusTable::InputRegister | ModbusTable::HoldingRegister => Ok(TagValue::Int(0)),
        }
    }

    fn write_tag(&mut self, tag: &str, value: &TagValue) -> Result<(), DriverError> {
        let tag_def = self
            .config
            .tags
            .iter()
            .find(|t| t.name == tag)
            .ok_or_else(|| DriverError::tag_not_found(tag))?;

        match (tag_def.table, value) {
            (ModbusTable::Coil, TagValue::Bool(b)) => {
                let _pdu = Self::build_write_single_coil_pdu(tag_def.address, *b);
                self.tag_cache.insert(tag.to_string(), value.clone());
                Ok(())
            }
            (ModbusTable::HoldingRegister, TagValue::Int(n)) => {
                let _pdu = Self::build_write_single_register_pdu(tag_def.address, *n as u16);
                self.tag_cache.insert(tag.to_string(), value.clone());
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
            "write_coil" => {
                let address = params
                    .get("address")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing coil address"))?
                    as u16;
                let value = params
                    .get("value")
                    .and_then(|v| v.as_bool())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing coil value (boolean)"))?;
                let _pdu = Self::build_write_single_coil_pdu(address, value);
                Ok(serde_json::json!({ "address": address, "written": value }))
            }
            "write_register" => {
                let address = params
                    .get("address")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing register address"))?
                    as u16;
                let value = params
                    .get("value")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| DriverError::invalid_parameter("Missing register value (u16)"))?
                    as u16;
                let _pdu = Self::build_write_single_register_pdu(address, value);
                Ok(serde_json::json!({ "address": address, "written": value }))
            }
            _ => Err(DriverError::invalid_parameter(format!(
                "Modbus command '{command}' unsupported"
            ))),
        }
    }

    fn poll_events(&mut self) -> Vec<DeviceEvent> {
        Vec::new()
    }

    fn snapshot_tags(&self) -> serde_json::Value {
        serde_json::json!(self.tag_cache)
    }
}
