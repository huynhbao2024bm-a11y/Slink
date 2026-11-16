use crate::modbus::{ModbusTcpConfig, ModbusTcpDriver};
use crate::mqtt::{MqttDriver, MqttDriverConfig, valid_mqtt_topic_prefix};
use crate::serial::{SerialDeviceProfile, SerialDriver, SerialPortConfig, valid_serial_port_name};
use crate::simulator::DigitalTwinSimulator;
use crate::types::{DeviceDriver, DeviceEvent, DriverError, DriverStatus, TagValue};
use crate::wal::{IdempotencyLedger, RecordedEvent, WalRecord, WalStore};
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;

const MAX_EVENT_HISTORY: usize = 500;
const MAX_STORES: usize = 512;

fn valid_driver_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id.chars().enumerate().all(|(idx, ch)| {
            ch.is_ascii_alphanumeric() || (idx > 0 && matches!(ch, '_' | '-' | '.'))
        })
}

fn valid_network_host(host: &str) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty() || trimmed.len() > 253 {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower == "169.254.169.254" || lower == "metadata.google.internal" {
        return false;
    }
    trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
}

/// Per-store isolated device, event, and idempotency coordinator.
pub struct DriverManager {
    drivers: BTreeMap<String, Box<dyn DeviceDriver>>,
    event_history: VecDeque<RecordedEvent>,
    next_event_seq: u64,
    idempotency: IdempotencyLedger,
}

impl Default for DriverManager {
    fn default() -> Self {
        Self::new()
    }
}

impl DriverManager {
    pub fn new() -> Self {
        Self {
            drivers: BTreeMap::new(),
            event_history: VecDeque::new(),
            next_event_seq: 0,
            idempotency: IdempotencyLedger::new(),
        }
    }

    /// Creates a store manager pre-seeded with the standard Digital Twin simulator.
    pub fn with_default_simulator() -> Self {
        let mut mgr = Self::new();
        mgr.register(Box::new(DigitalTwinSimulator::new("sim-warehouse-01")));
        mgr
    }

    pub fn register(&mut self, driver: Box<dyn DeviceDriver>) {
        self.drivers.insert(driver.id().to_string(), driver);
    }

    pub fn driver_count(&self) -> usize {
        self.drivers.len()
    }

    pub fn idempotency_count(&self) -> usize {
        self.idempotency.len()
    }

    pub fn latest_event_seq(&self) -> u64 {
        self.next_event_seq
    }

    pub fn check_idempotency(
        &self,
        key: &str,
        request_digest: &str,
        canonical_request: &str,
    ) -> Result<Option<String>, String> {
        self.idempotency
            .lookup(key, request_digest, canonical_request)
    }

    pub fn record_idempotency(
        &mut self,
        key: String,
        request_digest: String,
        canonical_request: String,
        response_json: String,
    ) -> Result<(), String> {
        self.idempotency
            .record(key, request_digest, canonical_request, response_json)
    }

    pub fn get_status(&self, driver_id: &str) -> Option<DriverStatus> {
        self.drivers.get(driver_id).map(|d| d.status())
    }

    pub fn has_emergency_stop(&self) -> bool {
        self.drivers
            .values()
            .any(|d| d.status() == DriverStatus::EmergencyStopped)
    }

    pub fn connect_driver(&mut self, driver_id: &str) -> Result<DriverStatus, DriverError> {
        let driver = self.drivers.get_mut(driver_id).ok_or_else(|| {
            DriverError::new(
                "driver_not_found",
                format!("Driver '{driver_id}' not found"),
            )
        })?;
        driver.connect()?;
        Ok(driver.status())
    }

    pub fn disconnect_driver(&mut self, driver_id: &str) -> Result<DriverStatus, DriverError> {
        let driver = self.drivers.get_mut(driver_id).ok_or_else(|| {
            DriverError::new(
                "driver_not_found",
                format!("Driver '{driver_id}' not found"),
            )
        })?;
        driver.disconnect()?;
        Ok(driver.status())
    }

    pub fn register_profile(&mut self, spec: &Value) -> Result<Value, DriverError> {
        let obj = spec.as_object().ok_or_else(|| {
            DriverError::invalid_parameter("Profile payload must be a JSON object")
        })?;
        let driver_id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .ok_or_else(|| DriverError::invalid_parameter("Missing driver 'id'"))?;
        if !valid_driver_id(driver_id) {
            return Err(DriverError::invalid_parameter("Invalid driver 'id' format"));
        }
        if self.drivers.contains_key(driver_id) {
            return Err(DriverError::invalid_parameter(format!(
                "Driver '{driver_id}' is already registered"
            )));
        }

        let driver_type = obj
            .get("type")
            .and_then(Value::as_str)
            .map(str::trim)
            .ok_or_else(|| DriverError::invalid_parameter("Missing driver 'type'"))?;
        let auto_connect = obj
            .get("autoConnect")
            .and_then(Value::as_bool)
            .unwrap_or(driver_type == "simulator");

        let mut driver: Box<dyn DeviceDriver> = match driver_type {
            "simulator" => Box::new(DigitalTwinSimulator::new(driver_id)),
            "modbus_tcp" => build_modbus_driver(driver_id, obj)?,
            "mqtt" => build_mqtt_driver(driver_id, obj)?,
            "serial" => build_serial_driver(driver_id, obj)?,
            _ => {
                return Err(DriverError::invalid_parameter(format!(
                    "Unsupported driver type '{driver_type}'"
                )));
            }
        };

        if auto_connect {
            driver.connect()?;
        }

        let response = json!({
            "id": driver.id(),
            "protocol": driver.protocol(),
            "status": driver.status(),
            "tags": driver.snapshot_tags(),
        });
        self.register(driver);
        Ok(response)
    }

    pub fn list_drivers(&self) -> Vec<(String, String, DriverStatus, Value)> {
        self.drivers
            .values()
            .map(|d| {
                (
                    d.id().to_string(),
                    d.protocol().to_string(),
                    d.status(),
                    d.snapshot_tags(),
                )
            })
            .collect()
    }

    pub fn read_tag(&self, driver_id: &str, tag: &str) -> Result<TagValue, DriverError> {
        let driver = self.drivers.get(driver_id).ok_or_else(|| {
            DriverError::new(
                "driver_not_found",
                format!("Driver '{driver_id}' not found"),
            )
        })?;
        driver.read_tag(tag)
    }

    pub fn write_tag(
        &mut self,
        driver_id: &str,
        tag: &str,
        value: &TagValue,
    ) -> Result<(), DriverError> {
        let driver = self.drivers.get_mut(driver_id).ok_or_else(|| {
            DriverError::new(
                "driver_not_found",
                format!("Driver '{driver_id}' not found"),
            )
        })?;
        driver.write_tag(tag, value)
    }

    pub fn execute_command(
        &mut self,
        driver_id: &str,
        command: &str,
        params: &Value,
    ) -> Result<Value, DriverError> {
        let driver = self.drivers.get_mut(driver_id).ok_or_else(|| {
            DriverError::new(
                "driver_not_found",
                format!("Driver '{driver_id}' not found"),
            )
        })?;
        driver.execute_command(command, params)
    }

    fn record_events_into_history(&mut self, events: &[DeviceEvent], record_history: bool) {
        if !record_history {
            return;
        }
        for event in events {
            self.next_event_seq = self.next_event_seq.saturating_add(1);
            while self.event_history.len() >= MAX_EVENT_HISTORY {
                self.event_history.pop_front();
            }
            self.event_history.push_back(RecordedEvent {
                seq: self.next_event_seq,
                event: event.clone(),
            });
        }
    }

    pub fn poll_driver_events(
        &mut self,
        driver_id: &str,
        record_history: bool,
    ) -> Vec<DeviceEvent> {
        let Some(driver) = self.drivers.get_mut(driver_id) else {
            return Vec::new();
        };
        let events = driver.poll_events();
        self.record_events_into_history(&events, record_history);
        events
    }

    pub fn poll_all_events(&mut self) -> Vec<DeviceEvent> {
        self.poll_all_events_internal(true)
    }

    pub(crate) fn poll_all_events_internal(&mut self, record_history: bool) -> Vec<DeviceEvent> {
        let mut all_events = Vec::new();
        for driver in self.drivers.values_mut() {
            all_events.extend(driver.poll_events());
        }
        self.record_events_into_history(&all_events, record_history);
        all_events
    }

    pub fn query_events_since(&self, since_seq: u64, limit: usize) -> Vec<RecordedEvent> {
        let capped = limit.clamp(1, 200);
        self.event_history
            .iter()
            .filter(|entry| entry.seq > since_seq)
            .take(capped)
            .cloned()
            .collect()
    }
}

fn build_modbus_driver(
    driver_id: &str,
    obj: &serde_json::Map<String, Value>,
) -> Result<Box<dyn DeviceDriver>, DriverError> {
    let mut cfg = ModbusTcpConfig::default();
    if let Some(host_val) = obj.get("host") {
        let host = host_val
            .as_str()
            .map(str::trim)
            .filter(|h| valid_network_host(h))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid Modbus host"))?;
        cfg.host = host.to_string();
    }
    if let Some(port) = obj.get("port") {
        let p = port
            .as_u64()
            .and_then(|v| u16::try_from(v).ok())
            .filter(|&p| p > 0)
            .ok_or_else(|| DriverError::invalid_parameter("Modbus port outside 1..=65535"))?;
        cfg.port = p;
    }
    if let Some(unit_id) = obj.get("unitId") {
        let u = unit_id
            .as_u64()
            .and_then(|v| u8::try_from(v).ok())
            .ok_or_else(|| DriverError::invalid_parameter("Modbus unitId outside 0..=255"))?;
        cfg.unit_id = u;
    }
    if let Some(tags_val) = obj.get("tags") {
        cfg.tags = serde_json::from_value(tags_val.clone()).map_err(|e| {
            DriverError::invalid_parameter(format!("Invalid Modbus tags definition: {e}"))
        })?;
    }
    Ok(Box::new(ModbusTcpDriver::new(driver_id, cfg)))
}

fn build_mqtt_driver(
    driver_id: &str,
    obj: &serde_json::Map<String, Value>,
) -> Result<Box<dyn DeviceDriver>, DriverError> {
    let mut cfg = MqttDriverConfig::default();
    if let Some(host_val) = obj.get("brokerHost") {
        let host = host_val
            .as_str()
            .map(str::trim)
            .filter(|h| valid_network_host(h))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid MQTT brokerHost"))?;
        cfg.broker_host = host.to_string();
    }
    if let Some(port) = obj.get("brokerPort") {
        let p = port
            .as_u64()
            .and_then(|v| u16::try_from(v).ok())
            .filter(|&p| p > 0)
            .ok_or_else(|| DriverError::invalid_parameter("MQTT brokerPort outside 1..=65535"))?;
        cfg.broker_port = p;
    }
    if let Some(client_val) = obj.get("clientId") {
        let cid = client_val
            .as_str()
            .map(str::trim)
            .filter(|s| valid_driver_id(s))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid MQTT clientId"))?;
        cfg.client_id = cid.to_string();
    }
    if let Some(prefix_val) = obj.get("telemetryPrefix") {
        let prefix = prefix_val
            .as_str()
            .map(str::trim)
            .filter(|p| valid_mqtt_topic_prefix(p))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid MQTT telemetryPrefix"))?;
        cfg.telemetry_topic_prefix = prefix.to_string();
    }
    if let Some(prefix_val) = obj.get("commandPrefix") {
        let prefix = prefix_val
            .as_str()
            .map(str::trim)
            .filter(|p| valid_mqtt_topic_prefix(p))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid MQTT commandPrefix"))?;
        cfg.command_topic_prefix = prefix.to_string();
    }
    Ok(Box::new(MqttDriver::new(driver_id, cfg)))
}

fn build_serial_driver(
    driver_id: &str,
    obj: &serde_json::Map<String, Value>,
) -> Result<Box<dyn DeviceDriver>, DriverError> {
    let mut cfg = SerialPortConfig::default();
    if let Some(port_val) = obj.get("portName") {
        let port_name = port_val
            .as_str()
            .map(str::trim)
            .filter(|p| valid_serial_port_name(p))
            .ok_or_else(|| {
                DriverError::invalid_parameter(
                    "Invalid serial portName (expected COM<n> or /dev/ttyUSB<n>/ttyACM<n>)",
                )
            })?;
        cfg.port_name = port_name.to_string();
    }
    if let Some(baud) = obj.get("baudRate") {
        let rate = baud
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .filter(|&r| (1200..=4_000_000).contains(&r))
            .ok_or_else(|| {
                DriverError::invalid_parameter("Serial baudRate must be within 1200..=4000000")
            })?;
        cfg.baud_rate = rate;
    }
    if let Some(profile_val) = obj.get("profile") {
        let profile_str = profile_val
            .as_str()
            .ok_or_else(|| DriverError::invalid_parameter("Serial profile must be a string"))?;
        cfg.profile = match profile_str {
            "electronic_scale" => SerialDeviceProfile::ElectronicScale,
            "barcode_scanner" => SerialDeviceProfile::BarcodeScanner,
            "relay_board" => SerialDeviceProfile::RelayBoard,
            "generic_ascii" => SerialDeviceProfile::GenericAscii,
            _ => {
                return Err(DriverError::invalid_parameter(format!(
                    "Unknown serial profile '{profile_str}'"
                )));
            }
        };
    }
    Ok(Box::new(SerialDriver::new(driver_id, cfg)))
}

/// Multi-tenant registry isolating device managers, events, idempotency, and WAL per `storeId`.
pub struct TenantDriverRegistry {
    stores: BTreeMap<String, DriverManager>,
    wal: Option<WalStore>,
    next_wal_seq: u64,
    replaying_wal: bool,
}

impl Default for TenantDriverRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl TenantDriverRegistry {
    pub fn new() -> Self {
        Self {
            stores: BTreeMap::new(),
            wal: None,
            next_wal_seq: 0,
            replaying_wal: false,
        }
    }

    pub fn store_mut(&mut self, store_id: &str) -> Result<&mut DriverManager, String> {
        if !self.stores.contains_key(store_id) {
            if self.stores.len() >= MAX_STORES {
                return Err("tenant_limit_exceeded: Store registry limit reached".to_string());
            }
            self.stores.insert(
                store_id.to_string(),
                DriverManager::with_default_simulator(),
            );
        }
        self.stores
            .get_mut(store_id)
            .ok_or_else(|| "internal_error: Failed to resolve store manager".to_string())
    }

    pub fn store_count(&self) -> usize {
        self.stores.len()
    }

    pub fn total_driver_count(&self) -> usize {
        self.stores.values().map(DriverManager::driver_count).sum()
    }

    pub fn total_idempotency_count(&self) -> usize {
        self.stores
            .values()
            .map(DriverManager::idempotency_count)
            .sum()
    }

    pub fn latest_event_seq(&self) -> u64 {
        self.stores
            .values()
            .map(DriverManager::latest_event_seq)
            .max()
            .unwrap_or(0)
    }

    pub fn wal_enabled(&self) -> bool {
        self.wal.is_some()
    }

    pub fn wal_seq(&self) -> u64 {
        self.next_wal_seq
    }

    pub fn is_replaying_wal(&self) -> bool {
        self.replaying_wal
    }

    /// Commits a command to the WAL BEFORE updating in-memory idempotency/WAL sequence counters.
    #[allow(clippy::too_many_arguments)]
    pub fn commit_executed_command(
        &mut self,
        store_id: &str,
        kind: &str,
        name: &str,
        payload: &Value,
        idempotency_key: Option<&str>,
        request_digest: &str,
        canonical_request: &str,
        response_json: &str,
        persist_payload_in_wal: bool,
    ) -> Result<(), String> {
        if !self.replaying_wal
            && let Some(wal) = &self.wal
            && (persist_payload_in_wal || idempotency_key.is_some())
        {
            let next_seq = self.next_wal_seq.saturating_add(1);
            let record = WalRecord {
                seq: next_seq,
                store_id: store_id.to_string(),
                kind: kind.to_string(),
                name: name.to_string(),
                payload: if persist_payload_in_wal {
                    payload.clone()
                } else {
                    json!({ "redacted": true })
                },
                idempotency_key: idempotency_key.map(str::to_owned),
                request_digest: Some(request_digest.to_string()),
                canonical_request: idempotency_key.map(|_| canonical_request.to_string()),
                response_json: idempotency_key.map(|_| response_json.to_string()),
            };
            // Persist atomically to disk BEFORE mutating in-memory WAL seq / idempotency cache
            wal.append(&record)?;
            self.next_wal_seq = next_seq;
        }

        if let Some(key) = idempotency_key {
            let store = self.store_mut(store_id)?;
            store.record_idempotency(
                key.to_string(),
                request_digest.to_string(),
                canonical_request.to_string(),
                response_json.to_string(),
            )?;
        }
        Ok(())
    }

    /// Atomically replays a WAL into a staged registry before swapping state into `self`.
    pub fn enable_wal(&mut self, path: PathBuf) -> Result<usize, String> {
        if self.wal.is_some() {
            return Err("wal_io_error: WAL is already enabled on this registry".to_string());
        }
        let store = WalStore::new(path);
        let records = store.read_all()?;
        let count = records.len();

        let mut staged = TenantDriverRegistry::new();
        staged.replaying_wal = true;

        for record in records {
            staged.next_wal_seq = staged.next_wal_seq.max(record.seq);
            let store_id = record.store_id.clone();
            if matches!(
                record.name.as_str(),
                "driver.register_profile"
                    | "driver.connect"
                    | "driver.disconnect"
                    | "device.write_tag"
                    | "device.command"
            ) {
                let replay_envelope = json!({
                    "version": 1,
                    "id": format!("wal-replay-{}", record.seq),
                    "storeId": store_id,
                    "kind": record.kind,
                    "name": record.name,
                    "payload": record.payload,
                });
                crate::dispatcher::dispatch_registry_envelope(
                    &mut staged,
                    &replay_envelope.to_string(),
                )?;
            }
            if let (Some(key), Some(digest), Some(resp)) = (
                record.idempotency_key,
                record.request_digest,
                record.response_json,
            ) {
                let canonical = record.canonical_request.unwrap_or_default();
                staged
                    .store_mut(&store_id)?
                    .record_idempotency(key, digest, canonical, resp)?;
            }
        }

        staged.replaying_wal = false;
        for mgr in staged.stores.values_mut() {
            let _ = mgr.poll_all_events_internal(false);
        }
        staged.wal = Some(store);
        *self = staged;
        Ok(count)
    }
}
