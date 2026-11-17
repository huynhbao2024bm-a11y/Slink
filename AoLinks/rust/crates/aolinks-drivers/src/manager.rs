use crate::modbus::{ModbusTcpConfig, ModbusTcpDriver, ModbusTransportMode};
use crate::mqtt::{MqttDriver, MqttDriverConfig, MqttTransportMode, valid_mqtt_topic_prefix};
use crate::opcua::{
    OpcUaConfig, OpcUaDriver, OpcUaNodeDefinition, OpcUaSecurityPolicy, OpcUaTransportMode,
    valid_opcua_node_id,
};
use crate::recipes::{LotGenealogyRecord, RecipeRegistry};
use crate::rules::{AutomationRule, RuleRegistry, make_rule_event};
use crate::serial::{SerialDeviceProfile, SerialDriver, SerialPortConfig, valid_serial_port_name};
use crate::simulator::DigitalTwinSimulator;
use crate::types::{
    DeviceDriver, DeviceEvent, DriverError, DriverStatus, MAX_DYNAMIC_TAGS, TagValue,
    is_safety_tag, now_ms, valid_tag_key,
};
use crate::uns_historian::{TelemetryPlatform, tag_value_to_milli};
use crate::wal::{IdempotencyLedger, RecordedEvent, WalRecord, WalStore};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

const MAX_EVENT_HISTORY: usize = 500;
const MAX_STORES: usize = 512;

fn valid_driver_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id.chars().enumerate().all(|(idx, ch)| {
            ch.is_ascii_alphanumeric() || (idx > 0 && matches!(ch, '_' | '-' | '.'))
        })
}

fn is_disallowed_ipv4(v4: Ipv4Addr) -> bool {
    let octets = v4.octets();
    let is_cgnat = octets[0] == 100 && (64..=127).contains(&octets[1]);
    let is_current_net = octets[0] == 0;
    v4.is_loopback()
        || v4.is_unspecified()
        || v4.is_link_local()
        || v4.is_multicast()
        || v4.is_broadcast()
        || is_cgnat
        || is_current_net
}

fn is_disallowed_ipv6(v6: Ipv6Addr) -> bool {
    if let Some(v4) = v6.to_ipv4_mapped().or_else(|| v6.to_ipv4()) {
        return is_disallowed_ipv4(v4);
    }
    let seg0 = v6.segments()[0];
    let is_link_local_unicast = (seg0 & 0xffc0) == 0xfe80;
    let is_unique_local = (seg0 & 0xfe00) == 0xfc00;
    v6.is_loopback()
        || v6.is_unspecified()
        || v6.is_multicast()
        || is_link_local_unicast
        || is_unique_local
}

/// Validates resolved IP addresses before opening outbound PLC/MQTT TCP sockets.
pub fn is_allowed_resolved_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !is_disallowed_ipv4(v4),
        IpAddr::V6(v6) => !is_disallowed_ipv6(v6),
    }
}

/// Validates PLC / broker hostnames or IP literals while blocking SSRF targets.
pub fn valid_network_host(host: &str) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty() || trimmed.len() > 253 {
        return false;
    }

    let unbracketed = if trimmed.starts_with('[') && trimmed.ends_with(']') {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };

    if let Ok(ip) = unbracketed.parse::<IpAddr>() {
        return is_allowed_resolved_ip(ip);
    }

    if trimmed.contains(':') || trimmed.starts_with('.') || trimmed.ends_with('.') {
        return false;
    }
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower == "metadata.google.internal"
        || lower.ends_with(".internal")
        || lower.starts_with("0x")
    {
        return false;
    }

    let labels: Vec<&str> = lower.split('.').collect();
    if labels.is_empty() {
        return false;
    }
    // Block octal/hex dotted IPv4 forms such as 0177.0.0.1 or 0x7f.0.0.1
    if labels.len() <= 4
        && labels.iter().all(|lbl| {
            !lbl.is_empty()
                && (lbl.chars().all(|c| c.is_ascii_digit())
                    || (lbl.starts_with("0x")
                        && lbl.len() > 2
                        && lbl[2..].chars().all(|c| c.is_ascii_hexdigit())))
        })
    {
        return false;
    }

    labels.iter().all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    })
}

/// Per-store isolated device, event, and idempotency coordinator.
pub struct DriverManager {
    drivers: BTreeMap<String, Box<dyn DeviceDriver>>,
    rules: RuleRegistry,
    recipes: RecipeRegistry,
    telemetry: TelemetryPlatform,
    event_history: VecDeque<RecordedEvent>,
    next_event_seq: u64,
    rule_event_seq: u64,
    replaying_wal: bool,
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
            rules: RuleRegistry::new(),
            recipes: RecipeRegistry::new(),
            telemetry: TelemetryPlatform::new(),
            event_history: VecDeque::new(),
            next_event_seq: 0,
            rule_event_seq: 0,
            replaying_wal: false,
            idempotency: IdempotencyLedger::new(),
        }
    }

    pub(crate) fn set_replaying_wal(&mut self, replaying: bool) {
        self.replaying_wal = replaying;
        for driver in self.drivers.values_mut() {
            driver.set_offline_replay(replaying);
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
        request_digest: &[u8; 32],
    ) -> Result<Option<String>, String> {
        self.idempotency.lookup(key, request_digest)
    }

    pub fn record_idempotency(
        &mut self,
        key: String,
        request_digest: [u8; 32],
        response_json: &str,
    ) -> Result<(), String> {
        self.idempotency.record(key, request_digest, response_json)
    }

    pub fn has_custom_drivers(&self) -> bool {
        self.drivers.keys().any(|id| id != "sim-warehouse-01")
            || !self.rules.is_empty()
            || !self.recipes.is_empty()
            || !self.telemetry.is_empty_state()
    }

    pub fn recipes(&self) -> &RecipeRegistry {
        &self.recipes
    }

    pub fn recipes_mut(&mut self) -> &mut RecipeRegistry {
        &mut self.recipes
    }

    /// Executes an ISA-88 versioned recipe atomically after verifying safety interlocks and all targets.
    pub fn execute_recipe(
        &mut self,
        recipe_id: &str,
        lot_id: &str,
        actor: &str,
        dry_run_only: bool,
    ) -> Result<Value, DriverError> {
        if let Some(interlock) = self.safety_interlock_error() {
            return Err(interlock);
        }
        let clean_lot = RecipeRegistry::validate_lot_id(lot_id)?;
        let clean_actor = RecipeRegistry::validate_actor(actor)?;
        let recipe = self
            .recipes
            .get_recipe(recipe_id)
            .cloned()
            .ok_or_else(|| DriverError::tag_not_found(recipe_id.trim()))?;

        // Pre-flight atomic validation pass before mutating any driver tag
        for sp in &recipe.setpoints {
            let driver = self.drivers.get(&sp.driver_id).ok_or_else(|| {
                DriverError::new(
                    "driver_not_found",
                    format!("Driver '{}' not found", sp.driver_id),
                )
            })?;
            if is_safety_tag(&sp.tag) {
                return Err(DriverError::interlock_open(format!(
                    "Recipe target '{}' cannot modify safety tag '{}'",
                    sp.driver_id, sp.tag
                )));
            }
            if !dry_run_only && driver.status() != DriverStatus::Connected {
                return Err(DriverError::not_connected(&sp.driver_id));
            }
        }

        let mut readings = Vec::with_capacity(recipe.setpoints.len());
        let mut rollback: Vec<(String, String, TagValue)> =
            Vec::with_capacity(recipe.setpoints.len());
        for sp in &recipe.setpoints {
            if !dry_run_only {
                let prev_val = self.read_tag(&sp.driver_id, &sp.tag).ok();
                if let Err(err) = self.write_tag(&sp.driver_id, &sp.tag, &sp.target_value) {
                    for (drv, tg, old) in rollback.into_iter().rev() {
                        let _ = self.write_tag(&drv, &tg, &old);
                    }
                    return Err(err);
                }
                if let Some(old) = prev_val {
                    rollback.push((sp.driver_id.clone(), sp.tag.clone(), old));
                }
            }
            readings.push(json!({
                "driverId": sp.driver_id,
                "tag": sp.tag,
                "targetValue": sp.target_value,
                "unit": sp.unit,
                "applied": !dry_run_only,
            }));
        }

        let record = LotGenealogyRecord {
            lot_id: clean_lot.to_string(),
            recipe_id: recipe.id.clone(),
            recipe_version: recipe.version,
            recipe_checksum: recipe.checksum_sha256.clone(),
            actor: clean_actor.to_string(),
            dry_run_only,
            applied_count: readings.len(),
            station_readings: readings.clone(),
            status: if dry_run_only {
                "dry_run_validated".to_string()
            } else {
                "executed".to_string()
            },
            occurred_at_ms: now_ms(),
        };
        self.recipes.record_lot(record.clone());

        Ok(json!({
            "lot": record,
            "recipe": {
                "id": recipe.id,
                "version": recipe.version,
                "checksumSha256": recipe.checksum_sha256,
            },
        }))
    }

    pub fn upsert_rule(&mut self, spec: &Value) -> Result<AutomationRule, DriverError> {
        self.rules.upsert(spec)
    }

    pub fn delete_rule(&mut self, rule_id: &str) -> Result<bool, DriverError> {
        self.rules.delete(rule_id)
    }

    pub fn list_rules(&self) -> Vec<AutomationRule> {
        self.rules.list()
    }

    pub fn telemetry(&self) -> &TelemetryPlatform {
        &self.telemetry
    }

    pub fn telemetry_mut(&mut self) -> &mut TelemetryPlatform {
        &mut self.telemetry
    }

    pub fn get_status(&self, driver_id: &str) -> Option<DriverStatus> {
        self.drivers.get(driver_id).map(|d| d.status())
    }

    pub fn has_emergency_stop(&self) -> bool {
        self.drivers
            .values()
            .any(|d| d.status() == DriverStatus::EmergencyStopped)
    }

    pub fn safety_interlock_error(&self) -> Option<DriverError> {
        if self.has_emergency_stop() {
            return Some(DriverError::emergency_stop_active());
        }
        let door_open = self
            .drivers
            .values()
            .any(|d| matches!(d.read_tag("safety.door_open"), Ok(TagValue::Bool(true))));
        if door_open {
            return Some(DriverError::interlock_open(
                "Safety door interlock is open; orchestrator execution blocked.",
            ));
        }
        None
    }

    pub fn has_active_safety_interlock(&self) -> bool {
        self.safety_interlock_error().is_some()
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
            "opcua" => build_opcua_driver(driver_id, obj)?,
            _ => {
                return Err(DriverError::invalid_parameter(format!(
                    "Unsupported driver type '{driver_type}'"
                )));
            }
        };

        driver.set_offline_replay(self.replaying_wal);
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
        driver.write_tag(tag, value)?;
        if !self.replaying_wal
            && let Some(val_milli) = tag_value_to_milli(value)
        {
            self.telemetry
                .record_driver_tag_if_bound(driver_id, tag, val_milli, true);
        }
        Ok(())
    }

    pub fn execute_command(
        &mut self,
        driver_id: &str,
        command: &str,
        params: &Value,
    ) -> Result<Value, DriverError> {
        if driver_id == "*" {
            return match command {
                "trip_estop" => {
                    let reason = params.get("reason").and_then(Value::as_str);
                    self.execute_safety_all("trip", reason)
                }
                "reset_estop" => {
                    let reason = params.get("reason").and_then(Value::as_str);
                    self.execute_safety_all("reset", reason)
                }
                _ => Err(DriverError::invalid_parameter(
                    "Wildcard driverId '*' is only supported for 'trip_estop' and 'reset_estop'",
                )),
            };
        }
        let driver = self.drivers.get_mut(driver_id).ok_or_else(|| {
            DriverError::new(
                "driver_not_found",
                format!("Driver '{driver_id}' not found"),
            )
        })?;
        let res = driver.execute_command(command, params)?;
        let written_node_sample = if !self.replaying_wal && command == "write_node" {
            res.get("tag").and_then(Value::as_str).and_then(|tag| {
                driver
                    .read_tag(tag)
                    .ok()
                    .and_then(|val| tag_value_to_milli(&val))
                    .map(|val_milli| (tag.to_string(), val_milli))
            })
        } else {
            None
        };
        if let Some((tag, val_milli)) = written_node_sample {
            self.telemetry
                .record_driver_tag_if_bound(driver_id, &tag, val_milli, true);
        }
        if matches!(command, "trip_estop" | "open_safety_door") {
            let title = if command == "trip_estop" {
                format!("Dừng khẩn cấp (E-Stop) trên {driver_id}")
            } else {
                format!("Cửa an toàn mở trên {driver_id}")
            };
            if let Err(err) = self.telemetry.raise_alarm(&json!({
                "id": format!("safety:{driver_id}:{command}"),
                "source": driver_id,
                "title": title,
                "priority": "critical",
                "details": { "command": command, "safetyInterlock": true },
            })) {
                eprintln!(
                    "AoLinks critical safety alarm warning for {driver_id}/{command}: {}: {}",
                    err.code, err.message
                );
            }
        } else if command == "reset_estop" {
            let _ = self
                .telemetry
                .clear_alarm(&format!("safety:{driver_id}:trip_estop"));
        } else if command == "close_safety_door" {
            let _ = self
                .telemetry
                .clear_alarm(&format!("safety:{driver_id}:open_safety_door"));
        }
        Ok(res)
    }

    /// Atomically trips or resets E-Stop across every registered driver in the store.
    pub fn execute_safety_all(
        &mut self,
        action: &str,
        reason: Option<&str>,
    ) -> Result<Value, DriverError> {
        let clean_action = action.trim();
        let (normalized_action, command) = match clean_action {
            "trip" | "trip_estop" => ("trip", "trip_estop"),
            "reset" | "reset_estop" => ("reset", "reset_estop"),
            _ => {
                return Err(DriverError::invalid_parameter(
                    "Invalid safety action; expected 'trip' or 'reset'",
                ));
            }
        };
        let clean_reason = match reason {
            Some(r) => {
                let t = r.trim();
                if t.len() > 240 {
                    return Err(DriverError::invalid_parameter(
                        "Safety reason exceeds 240 characters",
                    ));
                }
                if t.is_empty() { None } else { Some(t) }
            }
            None => None,
        };

        let driver_ids: Vec<String> = self.drivers.keys().cloned().collect();
        if command == "reset_estop" {
            for id in &driver_ids {
                if let Some(driver) = self.drivers.get(id) {
                    if !driver.protocol().starts_with("simulator/") {
                        return Err(DriverError::interlock_open(format!(
                            "Cannot software-reset store E-Stop: physical driver '{id}' ({}) requires physical safety relay reset",
                            driver.protocol()
                        )));
                    }
                    if matches!(
                        driver.read_tag("safety.door_open"),
                        Ok(TagValue::Bool(true))
                    ) {
                        return Err(DriverError::interlock_open(format!(
                            "Cannot reset store E-Stop while safety door on '{id}' is open"
                        )));
                    }
                }
            }
        }

        let params = clean_reason.map_or_else(|| json!({}), |r| json!({ "reason": r }));
        let mut results = Vec::with_capacity(driver_ids.len());
        for id in &driver_ids {
            let outcome = self.execute_command(id, command, &params)?;
            results.push(json!({
                "driverId": id,
                "result": outcome,
            }));
        }

        Ok(json!({
            "action": normalized_action,
            "command": command,
            "affectedDrivers": driver_ids,
            "results": results,
            "safetyInterlockActive": self.safety_interlock_error().is_some(),
            "reason": clean_reason,
        }))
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

    fn evaluate_and_record_events(
        &mut self,
        raw_events: Vec<DeviceEvent>,
        record_history: bool,
    ) -> Vec<DeviceEvent> {
        let mut combined = Vec::with_capacity(raw_events.len());
        for evt in raw_events {
            combined.push(evt.clone());
            if !record_history || self.rules.is_empty() {
                continue;
            }
            let matching = self.rules.matching_rules_for(&evt.event_type);
            for rule in matching {
                let matched = RuleRegistry::evaluate_event(&rule, &evt).unwrap_or(false);
                if !matched {
                    continue;
                }
                combined.push(make_rule_event(
                    &mut self.rule_event_seq,
                    &rule,
                    "rule.matched",
                    json!({
                        "ruleId": rule.id,
                        "ruleName": rule.name,
                        "sourceEventId": evt.id,
                        "sourceDeviceId": evt.device_id,
                        "autoActuate": rule.auto_actuate,
                    }),
                ));
                if rule.auto_actuate
                    && let (Some(driver_id), Some(cmd)) = (
                        rule.target_driver_id.as_deref(),
                        rule.target_command.as_deref(),
                    )
                {
                    if let Some(interlock) = self.safety_interlock_error() {
                        combined.push(make_rule_event(
                            &mut self.rule_event_seq,
                            &rule,
                            "rule.actuation_blocked",
                            json!({
                                "ruleId": rule.id,
                                "targetDriverId": driver_id,
                                "targetCommand": cmd,
                                "code": interlock.code,
                                "message": interlock.message,
                            }),
                        ));
                        continue;
                    }
                    match self.execute_command(driver_id, cmd, &rule.target_params) {
                        Ok(actuation_res) => {
                            combined.push(make_rule_event(
                                &mut self.rule_event_seq,
                                &rule,
                                "rule.actuated",
                                json!({
                                    "ruleId": rule.id,
                                    "targetDriverId": driver_id,
                                    "targetCommand": cmd,
                                    "result": actuation_res,
                                }),
                            ));
                            if let Some(driver) = self.drivers.get_mut(driver_id) {
                                combined.extend(driver.poll_events());
                            }
                        }
                        Err(err) => {
                            combined.push(make_rule_event(
                                &mut self.rule_event_seq,
                                &rule,
                                "rule.actuation_failed",
                                json!({
                                    "ruleId": rule.id,
                                    "targetDriverId": driver_id,
                                    "targetCommand": cmd,
                                    "code": err.code,
                                    "message": err.message,
                                }),
                            ));
                        }
                    }
                }
            }
        }
        self.record_events_into_history(&combined, record_history);
        combined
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
        self.evaluate_and_record_events(events, record_history)
    }

    pub fn poll_all_events(&mut self) -> Vec<DeviceEvent> {
        self.poll_all_events_internal(true)
    }

    pub(crate) fn poll_all_events_internal(&mut self, record_history: bool) -> Vec<DeviceEvent> {
        let mut all_events = Vec::new();
        for driver in self.drivers.values_mut() {
            all_events.extend(driver.poll_events());
        }
        self.evaluate_and_record_events(all_events, record_history)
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
    } else if !valid_network_host(&cfg.host) {
        return Err(DriverError::invalid_parameter(
            "Modbus registration requires a valid non-loopback 'host'",
        ));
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
        if cfg.tags.len() > MAX_DYNAMIC_TAGS {
            return Err(DriverError::invalid_parameter(format!(
                "Modbus tags definition exceeds maximum {MAX_DYNAMIC_TAGS} tags"
            )));
        }
        for t in &cfg.tags {
            if is_safety_tag(&t.name) || !valid_tag_key(&t.name) {
                return Err(DriverError::interlock_open(format!(
                    "Modbus tag '{}' is invalid or reserved for safety interlocks",
                    t.name
                )));
            }
        }
    }
    if let Some(mode_val) = obj.get("transportMode") {
        let mode_str = mode_val.as_str().ok_or_else(|| {
            DriverError::invalid_parameter("Modbus transportMode must be a string")
        })?;
        cfg.transport_mode = match mode_str {
            "simulated" => ModbusTransportMode::Simulated,
            "tcp_live" => ModbusTransportMode::TcpLive,
            _ => {
                return Err(DriverError::invalid_parameter(
                    "Invalid Modbus transportMode (expected 'simulated' or 'tcp_live')",
                ));
            }
        };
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
    } else if !valid_network_host(&cfg.broker_host) {
        return Err(DriverError::invalid_parameter(
            "MQTT registration requires a valid non-loopback 'brokerHost'",
        ));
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
    if let Some(mode_val) = obj.get("transportMode") {
        let mode_str = mode_val
            .as_str()
            .ok_or_else(|| DriverError::invalid_parameter("MQTT transportMode must be a string"))?;
        cfg.transport_mode = match mode_str {
            "simulated" => MqttTransportMode::Simulated,
            "tcp_live" => MqttTransportMode::TcpLive,
            _ => {
                return Err(DriverError::invalid_parameter(
                    "Invalid MQTT transportMode (expected 'simulated' or 'tcp_live')",
                ));
            }
        };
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

fn build_opcua_driver(
    driver_id: &str,
    obj: &serde_json::Map<String, Value>,
) -> Result<Box<dyn DeviceDriver>, DriverError> {
    let mut cfg = OpcUaConfig::default();
    if let Some(host_val) = obj.get("host") {
        let host = host_val
            .as_str()
            .map(str::trim)
            .filter(|h| valid_network_host(h))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid OPC UA host"))?;
        cfg.host = host.to_string();
    } else if !valid_network_host(&cfg.host) {
        return Err(DriverError::invalid_parameter(
            "OPC UA registration requires a valid non-loopback 'host'",
        ));
    }
    if let Some(port) = obj.get("port") {
        let p = port
            .as_u64()
            .and_then(|v| u16::try_from(v).ok())
            .filter(|&p| p > 0)
            .ok_or_else(|| DriverError::invalid_parameter("OPC UA port outside 1..=65535"))?;
        cfg.port = p;
    }
    if let Some(ns_val) = obj.get("namespaceUri") {
        let ns = ns_val
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 160 && !s.chars().any(char::is_control))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid OPC UA namespaceUri"))?;
        cfg.namespace_uri = ns.to_string();
    }
    if let Some(pol_val) = obj.get("securityPolicy") {
        let pol = pol_val.as_str().ok_or_else(|| {
            DriverError::invalid_parameter("OPC UA securityPolicy must be a string")
        })?;
        cfg.security_policy = match pol {
            "none" => OpcUaSecurityPolicy::None,
            "basic256sha256_sign_and_encrypt" => OpcUaSecurityPolicy::Basic256Sha256SignAndEncrypt,
            _ => {
                return Err(DriverError::invalid_parameter(
                    "Invalid OPC UA securityPolicy",
                ));
            }
        };
    }
    if let Some(mode_val) = obj.get("transportMode") {
        let mode_str = mode_val.as_str().ok_or_else(|| {
            DriverError::invalid_parameter("OPC UA transportMode must be a string")
        })?;
        cfg.transport_mode = match mode_str {
            "simulated" => OpcUaTransportMode::Simulated,
            "tcp_live" => OpcUaTransportMode::TcpLive,
            _ => {
                return Err(DriverError::invalid_parameter(
                    "Invalid OPC UA transportMode (expected 'simulated' or 'tcp_live')",
                ));
            }
        };
    }
    if let Some(nodes_val) = obj.get("nodes") {
        let nodes: Vec<OpcUaNodeDefinition> =
            serde_json::from_value(nodes_val.clone()).map_err(|e| {
                DriverError::invalid_parameter(format!("Invalid OPC UA nodes definition: {e}"))
            })?;
        if nodes.len() > MAX_DYNAMIC_TAGS {
            return Err(DriverError::invalid_parameter(format!(
                "OPC UA nodes definition exceeds maximum {MAX_DYNAMIC_TAGS}"
            )));
        }
        for n in &nodes {
            if is_safety_tag(&n.tag) || !valid_tag_key(&n.tag) || !valid_opcua_node_id(&n.node_id) {
                return Err(DriverError::interlock_open(format!(
                    "OPC UA node '{}' ({}) is invalid or reserved for safety interlocks",
                    n.tag, n.node_id
                )));
            }
        }
        cfg.nodes = nodes;
    }
    Ok(Box::new(OpcUaDriver::new(driver_id, cfg)))
}

/// Multi-tenant registry isolating device managers, events, idempotency, and WAL per `storeId`.
pub struct TenantDriverRegistry {
    stores: RwLock<BTreeMap<String, Arc<Mutex<DriverManager>>>>,
    store_lru: Mutex<VecDeque<String>>,
    wal: Mutex<Option<WalStore>>,
    next_wal_seq: AtomicU64,
    replaying_wal: AtomicBool,
    max_stores: usize,
}

impl Default for TenantDriverRegistry {
    fn default() -> Self {
        Self::new()
    }
}

fn touch_store_lru(lru: &Mutex<VecDeque<String>>, store_id: &str) {
    let mut guard = match lru.lock() {
        Ok(g) => g,
        Err(e) => e.into_inner(),
    };
    if guard.back().map(String::as_str) == Some(store_id) {
        return;
    }
    if let Some(pos) = guard.iter().position(|id| id == store_id) {
        guard.remove(pos);
    }
    guard.push_back(store_id.to_string());
}

fn should_replay_wal_record(name: &str, payload: &Value) -> bool {
    match name {
        "driver.register_profile"
        | "driver.connect"
        | "driver.disconnect"
        | "device.write_tag"
        | "rule.upsert"
        | "rule.delete"
        | "recipe.upsert"
        | "recipe.delete"
        | "safety.estop_all"
        | "uns.bind_tag"
        | "alarm.raise"
        | "alarm.acknowledge"
        | "alarm.shelve"
        | "alarm.clear" => true,
        "device.command" => matches!(
            payload.get("command").and_then(Value::as_str),
            Some("trip_estop" | "reset_estop" | "open_safety_door" | "close_safety_door")
        ),
        _ => false,
    }
}

#[derive(Default)]
struct AlarmWalTracker {
    raise_seq: Option<u64>,
    ack_seq: Option<u64>,
    shelve_seq: Option<u64>,
    clear_seq: Option<u64>,
    cleared_acked: bool,
    last_seq: u64,
}

type SafetyCycleMap<'a> = BTreeMap<(String, String, &'a str), (Option<u64>, Option<u64>)>;

fn record_safety_wal_transition<'a>(
    latest_safety: &mut SafetyCycleMap<'a>,
    latest_alarms: &mut BTreeMap<(String, String), AlarmWalTracker>,
    store_id: &str,
    driver_id: &str,
    kind: &'a str,
    is_trip: bool,
    seq: u64,
) {
    let alarm_cmd = if kind == "estop" {
        "trip_estop"
    } else {
        "open_safety_door"
    };
    let alarm_id = format!("safety:{driver_id}:{alarm_cmd}");
    if is_trip {
        latest_safety.insert(
            (store_id.to_string(), driver_id.to_string(), kind),
            (Some(seq), None),
        );
        let entry = latest_alarms
            .entry((store_id.to_string(), alarm_id))
            .or_default();
        if entry.clear_seq.is_some() {
            entry.shelve_seq = None;
        }
        entry.ack_seq = None;
        entry.clear_seq = None;
        entry.cleared_acked = false;
        entry.last_seq = seq;
    } else {
        let s_entry = latest_safety
            .entry((store_id.to_string(), driver_id.to_string(), kind))
            .or_default();
        s_entry.1 = Some(seq);
        let entry = latest_alarms
            .entry((store_id.to_string(), alarm_id))
            .or_default();
        entry.clear_seq = Some(seq);
        if entry.ack_seq.is_some() || entry.shelve_seq.is_some() {
            entry.cleared_acked = true;
        }
        entry.last_seq = seq;
    }
}

fn compact_wal_records(records: Vec<WalRecord>) -> Vec<WalRecord> {
    let mut keep_seqs: BTreeSet<u64> = BTreeSet::new();
    let mut latest_conn: BTreeMap<(String, String), u64> = BTreeMap::new();
    let mut first_connect_before_write: BTreeMap<(String, String), u64> = BTreeMap::new();
    let mut has_tag_write: BTreeSet<(String, String)> = BTreeSet::new();
    let mut latest_tag: BTreeMap<(String, String, String), u64> = BTreeMap::new();
    let mut uns_by_path: BTreeMap<(String, String), (String, String, u64)> = BTreeMap::new();
    let mut uns_by_driver_tag: BTreeMap<(String, String, String), String> = BTreeMap::new();
    let mut latest_safety: SafetyCycleMap<'_> = BTreeMap::new();
    let mut known_drivers: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut latest_rule: BTreeMap<(String, String), Option<u64>> = BTreeMap::new();
    let mut latest_recipe: BTreeMap<(String, String), Option<u64>> = BTreeMap::new();
    let mut latest_alarms: BTreeMap<(String, String), AlarmWalTracker> = BTreeMap::new();
    let mut idem_seqs: VecDeque<u64> = VecDeque::new();

    for rec in &records {
        known_drivers
            .entry(rec.store_id.clone())
            .or_default()
            .insert("sim-warehouse-01".to_string());
        if rec.idempotency_key.is_some() {
            if idem_seqs.len() >= 4_096 {
                idem_seqs.pop_front();
            }
            idem_seqs.push_back(rec.seq);
        }
        match rec.name.as_str() {
            "driver.register_profile" => {
                if let Some(driver_id) = rec
                    .payload
                    .get("id")
                    .or_else(|| rec.payload.get("driverId"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    known_drivers
                        .entry(rec.store_id.clone())
                        .or_default()
                        .insert(driver_id.to_string());
                }
                keep_seqs.insert(rec.seq);
            }
            "recipe.upsert" => {
                if let Some(recipe_id) =
                    rec.payload.get("id").and_then(Value::as_str).map(str::trim)
                    && !recipe_id.is_empty()
                {
                    latest_recipe
                        .insert((rec.store_id.clone(), recipe_id.to_string()), Some(rec.seq));
                }
            }
            "recipe.delete" => {
                if let Some(recipe_id) = rec
                    .payload
                    .get("id")
                    .or_else(|| rec.payload.get("recipeId"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    && !recipe_id.is_empty()
                {
                    latest_recipe.insert((rec.store_id.clone(), recipe_id.to_string()), None);
                }
            }
            "safety.estop_all" => {
                let action = rec
                    .payload
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("trip")
                    .trim();
                let is_trip = matches!(action, "trip" | "trip_estop");
                let is_reset = matches!(action, "reset" | "reset_estop");
                if (is_trip || is_reset)
                    && let Some(drivers) = known_drivers.get(&rec.store_id)
                {
                    for driver_id in drivers {
                        record_safety_wal_transition(
                            &mut latest_safety,
                            &mut latest_alarms,
                            &rec.store_id,
                            driver_id,
                            "estop",
                            is_trip,
                            rec.seq,
                        );
                    }
                }
            }
            "alarm.raise" => {
                if let Some(alarm_id) = rec.payload.get("id").and_then(Value::as_str).map(str::trim)
                    && !alarm_id.is_empty()
                {
                    let entry = latest_alarms
                        .entry((rec.store_id.clone(), alarm_id.to_string()))
                        .or_default();
                    if entry.clear_seq.is_some() {
                        entry.shelve_seq = None;
                    }
                    entry.raise_seq = Some(rec.seq);
                    entry.ack_seq = None;
                    entry.clear_seq = None;
                    entry.cleared_acked = false;
                    entry.last_seq = rec.seq;
                }
            }
            "alarm.acknowledge" => {
                if let Some(alarm_id) = rec.payload.get("id").and_then(Value::as_str).map(str::trim)
                    && !alarm_id.is_empty()
                {
                    let entry = latest_alarms
                        .entry((rec.store_id.clone(), alarm_id.to_string()))
                        .or_default();
                    entry.ack_seq = Some(rec.seq);
                    if entry.clear_seq.is_some() {
                        entry.cleared_acked = true;
                    }
                    entry.last_seq = rec.seq;
                }
            }
            "alarm.shelve" => {
                if let Some(alarm_id) = rec.payload.get("id").and_then(Value::as_str).map(str::trim)
                    && !alarm_id.is_empty()
                {
                    let entry = latest_alarms
                        .entry((rec.store_id.clone(), alarm_id.to_string()))
                        .or_default();
                    entry.shelve_seq = Some(rec.seq);
                    entry.last_seq = rec.seq;
                }
            }
            "alarm.clear" => {
                if let Some(alarm_id) = rec.payload.get("id").and_then(Value::as_str).map(str::trim)
                    && !alarm_id.is_empty()
                {
                    let entry = latest_alarms
                        .entry((rec.store_id.clone(), alarm_id.to_string()))
                        .or_default();
                    entry.clear_seq = Some(rec.seq);
                    let active_cycle_shelve = entry
                        .shelve_seq
                        .is_some_and(|s| s > entry.raise_seq.unwrap_or(0));
                    if entry.ack_seq.is_some() || active_cycle_shelve {
                        entry.cleared_acked = true;
                    }
                    entry.last_seq = rec.seq;
                }
            }
            "uns.bind_tag" => {
                if let (Some(uns_path), Some(driver_id), Some(tag)) = (
                    rec.payload
                        .get("unsPath")
                        .and_then(Value::as_str)
                        .map(str::trim),
                    rec.payload
                        .get("driverId")
                        .and_then(Value::as_str)
                        .map(str::trim),
                    rec.payload
                        .get("tag")
                        .and_then(Value::as_str)
                        .map(str::trim),
                ) && !uns_path.is_empty()
                    && !driver_id.is_empty()
                    && !tag.is_empty()
                {
                    if let Some((old_drv, old_tag, _)) =
                        uns_by_path.get(&(rec.store_id.clone(), uns_path.to_string()))
                    {
                        uns_by_driver_tag.remove(&(
                            rec.store_id.clone(),
                            old_drv.clone(),
                            old_tag.clone(),
                        ));
                    }
                    if let Some(old_path) = uns_by_driver_tag.insert(
                        (rec.store_id.clone(), driver_id.to_string(), tag.to_string()),
                        uns_path.to_string(),
                    ) && old_path != uns_path
                    {
                        uns_by_path.remove(&(rec.store_id.clone(), old_path));
                    }
                    uns_by_path.insert(
                        (rec.store_id.clone(), uns_path.to_string()),
                        (driver_id.to_string(), tag.to_string(), rec.seq),
                    );
                }
            }
            "rule.upsert" => {
                if let Some(rule_id) = rec.payload.get("id").and_then(Value::as_str).map(str::trim)
                    && !rule_id.is_empty()
                {
                    latest_rule.insert((rec.store_id.clone(), rule_id.to_string()), Some(rec.seq));
                }
            }
            "rule.delete" => {
                if let Some(rule_id) = rec.payload.get("id").and_then(Value::as_str).map(str::trim)
                    && !rule_id.is_empty()
                {
                    latest_rule.insert((rec.store_id.clone(), rule_id.to_string()), None);
                }
            }
            "driver.connect" => {
                if let Some(driver_id) = rec.payload.get("driverId").and_then(Value::as_str) {
                    let key = (rec.store_id.clone(), driver_id.to_string());
                    first_connect_before_write
                        .entry(key.clone())
                        .or_insert(rec.seq);
                    latest_conn.insert(key, rec.seq);
                }
            }
            "driver.disconnect" => {
                if let Some(driver_id) = rec.payload.get("driverId").and_then(Value::as_str) {
                    latest_conn.insert((rec.store_id.clone(), driver_id.to_string()), rec.seq);
                }
            }
            "device.write_tag" => {
                if let (Some(driver_id), Some(tag)) = (
                    rec.payload.get("driverId").and_then(Value::as_str),
                    rec.payload.get("tag").and_then(Value::as_str),
                ) {
                    has_tag_write.insert((rec.store_id.clone(), driver_id.to_string()));
                    latest_tag.insert(
                        (rec.store_id.clone(), driver_id.to_string(), tag.to_string()),
                        rec.seq,
                    );
                }
            }
            "device.command" => {
                if let (Some(driver_id), Some(cmd)) = (
                    rec.payload.get("driverId").and_then(Value::as_str),
                    rec.payload.get("command").and_then(Value::as_str),
                ) {
                    if driver_id == "*" {
                        if matches!(cmd, "trip_estop" | "reset_estop")
                            && let Some(drivers) = known_drivers.get(&rec.store_id)
                        {
                            for id in drivers {
                                record_safety_wal_transition(
                                    &mut latest_safety,
                                    &mut latest_alarms,
                                    &rec.store_id,
                                    id,
                                    "estop",
                                    cmd == "trip_estop",
                                    rec.seq,
                                );
                            }
                        }
                    } else {
                        known_drivers
                            .entry(rec.store_id.clone())
                            .or_default()
                            .insert(driver_id.to_string());
                        match cmd {
                            "trip_estop" => record_safety_wal_transition(
                                &mut latest_safety,
                                &mut latest_alarms,
                                &rec.store_id,
                                driver_id,
                                "estop",
                                true,
                                rec.seq,
                            ),
                            "reset_estop" => record_safety_wal_transition(
                                &mut latest_safety,
                                &mut latest_alarms,
                                &rec.store_id,
                                driver_id,
                                "estop",
                                false,
                                rec.seq,
                            ),
                            "open_safety_door" => record_safety_wal_transition(
                                &mut latest_safety,
                                &mut latest_alarms,
                                &rec.store_id,
                                driver_id,
                                "door",
                                true,
                                rec.seq,
                            ),
                            "close_safety_door" => record_safety_wal_transition(
                                &mut latest_safety,
                                &mut latest_alarms,
                                &rec.store_id,
                                driver_id,
                                "door",
                                false,
                                rec.seq,
                            ),
                            _ => {}
                        }
                    }
                }
            }
            _ => {}
        }
    }

    keep_seqs.extend(latest_conn.into_values());
    for key in has_tag_write {
        if let Some(seq) = first_connect_before_write.get(&key) {
            keep_seqs.insert(*seq);
        }
    }
    keep_seqs.extend(latest_tag.into_values());
    keep_seqs.extend(uns_by_path.into_values().map(|(_, _, seq)| seq));
    keep_seqs.extend(latest_rule.into_values().flatten());
    keep_seqs.extend(latest_recipe.into_values().flatten());
    let mut cleared_alarms: Vec<((String, String), AlarmWalTracker)> = Vec::new();
    for (key, tracker) in latest_alarms {
        if tracker.cleared_acked {
            cleared_alarms.push((key, tracker));
        } else {
            keep_seqs.extend(tracker.raise_seq);
            keep_seqs.extend(tracker.ack_seq);
            keep_seqs.extend(tracker.shelve_seq);
            keep_seqs.extend(tracker.clear_seq);
        }
    }
    cleared_alarms.sort_by_key(|(_, a)| std::cmp::Reverse(a.last_seq));
    let mut evicted_safety_alarms: BTreeSet<(String, String)> = BTreeSet::new();
    for (idx, (key, tracker)) in cleared_alarms.into_iter().enumerate() {
        if idx < 256 {
            keep_seqs.extend(tracker.raise_seq);
            keep_seqs.extend(tracker.ack_seq);
            keep_seqs.extend(tracker.shelve_seq);
            keep_seqs.extend(tracker.clear_seq);
        } else if key.1.starts_with("safety:") {
            evicted_safety_alarms.insert(key);
        }
    }
    for ((store_id, driver_id, kind), (trip_seq, reset_seq)) in latest_safety {
        let cmd = if kind == "estop" {
            "trip_estop"
        } else {
            "open_safety_door"
        };
        let alarm_id = format!("safety:{driver_id}:{cmd}");
        if reset_seq.is_some() && evicted_safety_alarms.contains(&(store_id, alarm_id)) {
            continue;
        }
        keep_seqs.extend(trip_seq);
        keep_seqs.extend(reset_seq);
    }
    keep_seqs.extend(idem_seqs);

    records
        .into_iter()
        .filter(|rec| keep_seqs.contains(&rec.seq))
        .collect()
}

impl TenantDriverRegistry {
    pub fn new() -> Self {
        Self::with_max_stores(MAX_STORES)
    }

    pub fn with_max_stores(max_stores: usize) -> Self {
        Self {
            stores: RwLock::new(BTreeMap::new()),
            store_lru: Mutex::new(VecDeque::new()),
            wal: Mutex::new(None),
            next_wal_seq: AtomicU64::new(0),
            replaying_wal: AtomicBool::new(false),
            max_stores: max_stores.max(1),
        }
    }

    /// Resolves or initializes an isolated per-store driver manager under sharded locking.
    pub fn get_or_init_store(&self, store_id: &str) -> Result<Arc<Mutex<DriverManager>>, String> {
        {
            let read_guard = self
                .stores
                .read()
                .map_err(|_| "internal_error: Store registry lock poisoned".to_string())?;
            if let Some(existing) = read_guard.get(store_id) {
                let cloned = Arc::clone(existing);
                drop(read_guard);
                touch_store_lru(&self.store_lru, store_id);
                return Ok(cloned);
            }
        }

        let mut write_guard = self
            .stores
            .write()
            .map_err(|_| "internal_error: Store registry lock poisoned".to_string())?;
        if let Some(existing) = write_guard.get(store_id) {
            let cloned = Arc::clone(existing);
            drop(write_guard);
            touch_store_lru(&self.store_lru, store_id);
            return Ok(cloned);
        }

        if write_guard.len() >= self.max_stores {
            let mut lru = self
                .store_lru
                .lock()
                .map_err(|_| "internal_error: Store LRU lock poisoned".to_string())?;
            let mut evict_idx: Option<usize> = None;
            for (idx, candidate_id) in lru.iter().enumerate() {
                if let Some(arc) = write_guard.get(candidate_id)
                    && let Ok(mgr) = arc.try_lock()
                    && !mgr.has_active_safety_interlock()
                    && !mgr.has_custom_drivers()
                {
                    evict_idx = Some(idx);
                    break;
                }
            }
            if let Some(idx) = evict_idx
                && let Some(evicted_id) = lru.remove(idx)
            {
                write_guard.remove(&evicted_id);
            }
            if write_guard.len() >= self.max_stores {
                return Err("tenant_limit_exceeded: Store registry limit reached".to_string());
            }
        }

        let arc = Arc::new(Mutex::new(DriverManager::with_default_simulator()));
        write_guard.insert(store_id.to_string(), Arc::clone(&arc));
        drop(write_guard);
        touch_store_lru(&self.store_lru, store_id);
        Ok(arc)
    }

    pub fn check_store_interlock(&self, store_id: &str) -> Result<Option<DriverError>, String> {
        let store_arc = self.get_or_init_store(store_id)?;
        let mgr = store_arc
            .lock()
            .map_err(|_| "internal_error: Store manager lock poisoned".to_string())?;
        Ok(mgr.safety_interlock_error())
    }

    pub fn store_count(&self) -> usize {
        self.stores.read().map(|g| g.len()).unwrap_or(0)
    }

    pub fn total_driver_count(&self) -> usize {
        let stores: Vec<Arc<Mutex<DriverManager>>> = self
            .stores
            .read()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        stores
            .into_iter()
            .map(|arc| arc.lock().map(|m| m.driver_count()).unwrap_or(0))
            .sum()
    }

    pub fn total_idempotency_count(&self) -> usize {
        let stores: Vec<Arc<Mutex<DriverManager>>> = self
            .stores
            .read()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        stores
            .into_iter()
            .map(|arc| arc.lock().map(|m| m.idempotency_count()).unwrap_or(0))
            .sum()
    }

    pub fn latest_event_seq(&self) -> u64 {
        let stores: Vec<Arc<Mutex<DriverManager>>> = self
            .stores
            .read()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        stores
            .into_iter()
            .map(|arc| arc.lock().map(|m| m.latest_event_seq()).unwrap_or(0))
            .max()
            .unwrap_or(0)
    }

    pub fn wal_enabled(&self) -> bool {
        self.wal.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    pub fn wal_seq(&self) -> u64 {
        self.next_wal_seq.load(Ordering::Acquire)
    }

    pub fn is_replaying_wal(&self) -> bool {
        self.replaying_wal.load(Ordering::Acquire)
    }

    /// Commits a command to the WAL BEFORE updating in-memory idempotency/WAL sequence counters.
    #[allow(clippy::too_many_arguments)]
    pub fn commit_executed_command(
        &self,
        store_id: &str,
        kind: &str,
        name: &str,
        payload: &Value,
        idempotency_key: Option<&str>,
        request_digest: Option<[u8; 32]>,
        response_json: &str,
        persist_payload_in_wal: bool,
    ) -> Result<(), String> {
        if !self.is_replaying_wal() && (persist_payload_in_wal || idempotency_key.is_some()) {
            let mut wal_guard = self
                .wal
                .lock()
                .map_err(|_| "internal_error: WAL lock poisoned".to_string())?;
            if let Some(ref mut wal) = *wal_guard {
                let next_seq = self.next_wal_seq.load(Ordering::Acquire).saturating_add(1);
                let digest_hex = request_digest.map(|d| IdempotencyLedger::digest_hex(&d));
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
                    request_digest: digest_hex,
                    response_json: idempotency_key.map(|_| response_json.to_string()),
                };
                // Persist atomically to disk BEFORE mutating in-memory WAL seq / idempotency cache
                wal.append(&record)?;
                self.next_wal_seq.store(next_seq, Ordering::Release);
                if wal.needs_compaction() {
                    let all = wal.read_all()?;
                    let kept = compact_wal_records(all);
                    wal.compact_with_records(&kept)?;
                }
            }
        }

        if let (Some(key), Some(digest)) = (idempotency_key, request_digest) {
            let store_arc = self.get_or_init_store(store_id)?;
            let mut store = store_arc
                .lock()
                .map_err(|_| "internal_error: Store manager lock poisoned".to_string())?;
            store.record_idempotency(key.to_string(), digest, response_json)?;
        }
        Ok(())
    }

    /// Atomically replays a WAL into a staged registry before swapping state into `self`.
    pub fn enable_wal(&mut self, path: PathBuf) -> Result<usize, String> {
        {
            let guard = self
                .wal
                .lock()
                .map_err(|_| "internal_error: WAL lock poisoned".to_string())?;
            if guard.is_some() {
                return Err("wal_io_error: WAL is already enabled on this registry".to_string());
            }
        }
        let mut store = WalStore::new(path);
        let records = store.read_all()?;
        let count = records.len();

        let staged = TenantDriverRegistry::with_max_stores(self.max_stores);
        staged.replaying_wal.store(true, Ordering::Release);
        let mut max_seq = 0_u64;

        for record in records {
            max_seq = max_seq.max(record.seq);
            let store_id = record.store_id.clone();
            if should_replay_wal_record(&record.name, &record.payload) {
                if let Ok(store_arc) = staged.get_or_init_store(&store_id)
                    && let Ok(mut mgr) = store_arc.lock()
                {
                    mgr.set_replaying_wal(true);
                }
                let replay_envelope = json!({
                    "version": 1,
                    "id": format!("wal-replay-{}", record.seq),
                    "storeId": store_id,
                    "kind": record.kind,
                    "name": record.name,
                    "payload": record.payload,
                });
                if let Err(err) = crate::dispatcher::dispatch_registry_envelope(
                    &staged,
                    &replay_envelope.to_string(),
                ) {
                    eprintln!(
                        "AoLinks WAL replay skipped non-fatal entry seq {}: {err}",
                        record.seq
                    );
                }
            }
            if let (Some(key), Some(digest_hex), Some(resp)) = (
                record.idempotency_key,
                record.request_digest,
                record.response_json,
            ) && let Some(digest) = IdempotencyLedger::parse_digest_hex(&digest_hex)
            {
                let store_arc = staged.get_or_init_store(&store_id)?;
                let mut mgr = store_arc
                    .lock()
                    .map_err(|_| "internal_error: Store manager lock poisoned".to_string())?;
                mgr.record_idempotency(key, digest, &resp)?;
            }
        }

        staged.next_wal_seq.store(max_seq, Ordering::Release);
        staged.replaying_wal.store(false, Ordering::Release);
        if let Ok(stores_guard) = staged.stores.read() {
            for arc in stores_guard.values() {
                if let Ok(mut mgr) = arc.lock() {
                    mgr.set_replaying_wal(false);
                    let _ = mgr.poll_all_events_internal(false);
                }
            }
        }
        *staged
            .wal
            .lock()
            .map_err(|_| "internal_error: WAL lock poisoned".to_string())? = Some(store);
        *self = staged;
        Ok(count)
    }
}

#[cfg(test)]
mod wal_compaction_tests {
    use super::*;

    fn wal_rec(seq: u64, name: &str, payload: Value) -> WalRecord {
        WalRecord {
            seq,
            store_id: "store-a".to_string(),
            kind: "command".to_string(),
            name: name.to_string(),
            payload,
            idempotency_key: None,
            request_digest: None,
            response_json: None,
        }
    }

    #[test]
    fn compaction_bounds_uns_churn_and_preserves_alarm_and_safety_cycles() {
        let mut records = Vec::new();
        let mut seq = 1_u64;
        // Churn uns.bind_tag across 50 distinct paths for same (driverId, tag) -> keeps only 1!
        for i in 0..50 {
            records.push(wal_rec(
                seq,
                "uns.bind_tag",
                json!({
                    "unsPath": format!("factory/site/line/s_{i}/temp"),
                    "driverId": "plc-1",
                    "tag": "temp"
                }),
            ));
            seq += 1;
        }
        // Prior cycle shelved+cleared, new cycle raise+clear without ack -> must NOT inherit stale shelve!
        records.push(wal_rec(
            seq,
            "alarm.raise",
            json!({ "id": "a-cycle", "title": "C1" }),
        ));
        records.push(wal_rec(
            seq + 1,
            "alarm.shelve",
            json!({ "id": "a-cycle", "actor": "op", "durationSec": 120 }),
        ));
        records.push(wal_rec(seq + 2, "alarm.clear", json!({ "id": "a-cycle" })));
        let r2 = seq + 3;
        let c2 = seq + 4;
        records.push(wal_rec(
            r2,
            "alarm.raise",
            json!({ "id": "a-cycle", "title": "C2" }),
        ));
        records.push(wal_rec(c2, "alarm.clear", json!({ "id": "a-cycle" })));
        seq += 5;

        // Safety trip -> ack -> reset keeps initiating trip + ack + reset consistently
        let t_seq = seq;
        let a_seq = seq + 1;
        let rst_seq = seq + 2;
        records.push(wal_rec(
            t_seq,
            "device.command",
            json!({ "driverId": "sim-warehouse-01", "command": "trip_estop" }),
        ));
        records.push(wal_rec(
            a_seq,
            "alarm.acknowledge",
            json!({ "id": "safety:sim-warehouse-01:trip_estop", "actor": "op" }),
        ));
        records.push(wal_rec(
            rst_seq,
            "device.command",
            json!({ "driverId": "sim-warehouse-01", "command": "reset_estop" }),
        ));

        // raise -> shelve -> (no clear) -> raise -> clear keeps ClearedUnacked (NOT treated as ClearedAcked)
        let exp_s = rst_seq + 1;
        let exp_r2 = rst_seq + 2;
        let exp_c2 = rst_seq + 3;
        records.push(wal_rec(
            exp_s - 1,
            "alarm.raise",
            json!({ "id": "exp-cycle", "title": "E1" }),
        ));
        records.push(wal_rec(
            exp_s,
            "alarm.shelve",
            json!({ "id": "exp-cycle", "actor": "op", "durationSec": 60 }),
        ));
        records.push(wal_rec(
            exp_r2,
            "alarm.raise",
            json!({ "id": "exp-cycle", "title": "E2" }),
        ));
        records.push(wal_rec(exp_c2, "alarm.clear", json!({ "id": "exp-cycle" })));
        // Add 260 newer ClearedAcked alarms -> exp-cycle stays unacked and MUST remain!
        for i in 0..260_u64 {
            let base = exp_c2 + 1 + i * 3;
            let cid = format!("cleared-{i:03}");
            records.push(wal_rec(
                base,
                "alarm.raise",
                json!({ "id": cid, "title": "Done" }),
            ));
            records.push(wal_rec(
                base + 1,
                "alarm.acknowledge",
                json!({ "id": cid, "actor": "op" }),
            ));
            records.push(wal_rec(base + 2, "alarm.clear", json!({ "id": cid })));
        }

        let compacted = compact_wal_records(records);
        let kept_uns: Vec<_> = compacted
            .iter()
            .filter(|r| r.name == "uns.bind_tag")
            .collect();
        assert_eq!(kept_uns.len(), 1);
        assert_eq!(
            kept_uns[0].payload["unsPath"],
            "factory/site/line/s_49/temp"
        );

        let cycle_seqs: Vec<u64> = compacted
            .iter()
            .filter(|r| r.payload.get("id").and_then(Value::as_str) == Some("a-cycle"))
            .map(|r| r.seq)
            .collect();
        assert_eq!(cycle_seqs, vec![r2, c2]);

        assert!(compacted.iter().any(|r| r.seq == exp_r2));
        assert!(compacted.iter().any(|r| r.seq == exp_c2));

        // Safety alarm got evicted among >256 cleared alarms, so safety pair MUST NOT leave orphaned Unacked safety entry!
        let safety_seqs: Vec<u64> = compacted
            .iter()
            .filter(|r| r.seq == t_seq || r.seq == a_seq || r.seq == rst_seq)
            .map(|r| r.seq)
            .collect();
        assert!(safety_seqs.is_empty());
    }

    #[test]
    fn compaction_tracks_recipe_deletes_and_safety_estop_all_cycles() {
        let records = vec![
            wal_rec(
                1,
                "recipe.upsert",
                json!({ "id": "rcp-keep", "name": "Keep", "productCode": "P1", "setpoints": [] }),
            ),
            wal_rec(
                2,
                "recipe.upsert",
                json!({ "id": "rcp-drop", "name": "Drop", "productCode": "P2", "setpoints": [] }),
            ),
            wal_rec(3, "recipe.delete", json!({ "id": "rcp-drop" })),
            wal_rec(
                4,
                "driver.register_profile",
                json!({ "id": "plc-2", "protocol": "modbus_tcp" }),
            ),
            wal_rec(5, "safety.estop_all", json!({ "action": "trip" })),
        ];
        let compacted = compact_wal_records(records);
        assert!(compacted.iter().any(|r| r.seq == 1));
        assert!(!compacted.iter().any(|r| r.seq == 2));
        assert!(compacted.iter().any(|r| r.seq == 5));
    }
}
