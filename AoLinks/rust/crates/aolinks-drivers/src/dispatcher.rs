use crate::manager::{DriverManager, TenantDriverRegistry};
use crate::types::{DriverStatus, TagValue};
use crate::wal::IdempotencyLedger;
use aolinks_core::{analytics, dispatch_parsed};
use serde_json::{Value, json};

const MAX_MESSAGE_BYTES: usize = 256 * 1024;
const DEFAULT_STORE_ID: &str = "__default__";

fn valid_identifier(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_len
        && value.chars().enumerate().all(|(idx, ch)| {
            ch.is_ascii_alphanumeric() || (idx > 0 && matches!(ch, '.' | '_' | ':' | '-'))
        })
}

fn parse_tag_value(raw_val: &Value) -> Result<TagValue, String> {
    if let Some(b) = raw_val.as_bool() {
        Ok(TagValue::Bool(b))
    } else if let Some(i) = raw_val.as_i64() {
        Ok(TagValue::Int(i))
    } else if raw_val.as_u64().is_some() {
        Err("invalid_parameter: Integer tag value exceeds i64::MAX".to_string())
    } else if let Some(f) = raw_val.as_f64() {
        if f.is_finite() {
            Ok(TagValue::Float(f))
        } else {
            Err("invalid_parameter: Float tag value must be finite".to_string())
        }
    } else if let Some(s) = raw_val.as_str() {
        if s.len() > 1024 {
            return Err("invalid_parameter: String tag value exceeds 1024 bytes".to_string());
        }
        Ok(TagValue::String(s.to_string()))
    } else {
        Err("invalid_parameter: Unsupported tag value type (expected bool, integer, float, or string)".to_string())
    }
}

struct ParsedHeader<'a> {
    store_id: String,
    id: &'a str,
    kind: &'a str,
    name: &'a str,
    payload: Value,
    idempotency_key: Option<String>,
}

fn parse_envelope_header(parsed: &Value) -> Result<ParsedHeader<'_>, String> {
    let store_id = match parsed.get("storeId") {
        None | Some(Value::Null) => DEFAULT_STORE_ID.to_string(),
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| "invalid_parameter: storeId must be a string".to_string())?
                .trim();
            if !valid_identifier(s, 80) {
                return Err("invalid_parameter: Invalid storeId format".to_string());
            }
            s.to_string()
        }
    };

    let version = parsed.get("version").and_then(Value::as_u64).unwrap_or(0);
    if version != 1 {
        return Err("invalid_message: Unsupported envelope version".to_string());
    }

    let id = parsed
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_message: Missing message id".to_string())?;
    if !valid_identifier(id, 120) {
        return Err("invalid_message: Invalid message id format".to_string());
    }
    let kind = parsed
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_message: Missing message kind".to_string())?;
    let name = parsed
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_message: Missing message name".to_string())?;
    let payload = parsed.get("payload").cloned().unwrap_or(Value::Null);

    let idempotency_key: Option<String> = match parsed.get("idempotencyKey") {
        None | Some(Value::Null) => None,
        Some(_) if kind != "command" => {
            return Err(
                "invalid_parameter: idempotencyKey is only supported on command envelopes"
                    .to_string(),
            );
        }
        Some(v) => {
            let key = v
                .as_str()
                .ok_or_else(|| "invalid_parameter: idempotencyKey must be a string".to_string())?
                .trim();
            if !valid_identifier(key, 120) {
                return Err("invalid_parameter: Invalid idempotencyKey format".to_string());
            }
            Some(key.to_string())
        }
    };

    Ok(ParsedHeader {
        store_id,
        id,
        kind,
        name,
        payload,
        idempotency_key,
    })
}

fn is_orchestrator_route(kind: &str, name: &str) -> bool {
    matches!(
        (kind, name),
        (
            "command",
            "orchestrator.run_automotive" | "orchestrator.run_dag"
        )
    )
}

fn is_store_local_route(kind: &str, name: &str) -> bool {
    matches!(
        (kind, name),
        (
            "query",
            "device.list"
                | "engine.overview"
                | "device.read_tag"
                | "events.poll"
                | "rule.list"
                | "uns.list"
                | "historian.query"
                | "alarm.list"
                | "snf.peek"
                | "recipe.list"
                | "lot.list"
                | "analytics.reliability"
        ) | (
            "command",
            "driver.register_profile"
                | "driver.connect"
                | "driver.disconnect"
                | "device.write_tag"
                | "device.command"
                | "rule.upsert"
                | "rule.delete"
                | "uns.bind_tag"
                | "uns.check_watchdogs"
                | "historian.record"
                | "alarm.raise"
                | "alarm.acknowledge"
                | "alarm.shelve"
                | "alarm.clear"
                | "snf.ack"
                | "recipe.upsert"
                | "recipe.delete"
                | "recipe.execute"
                | "safety.estop_all"
                | "analytics.evaluate_spc"
                | "analytics.reliability"
        )
    )
}

/// Dispatches an envelope against an isolated multi-tenant `TenantDriverRegistry`.
pub fn dispatch_registry_envelope(
    registry: &TenantDriverRegistry,
    envelope_json: &str,
) -> Result<String, String> {
    if envelope_json.len() > MAX_MESSAGE_BYTES {
        return Err("invalid_message: Envelope exceeds 256 KB limit.".to_string());
    }
    let parsed: Value = serde_json::from_str(envelope_json)
        .map_err(|e| format!("invalid_message: Invalid JSON: {e}"))?;
    let header = parse_envelope_header(&parsed)?;

    let request_digest = header.idempotency_key.as_ref().map(|_| {
        IdempotencyLedger::canonical_request_digest(header.kind, header.name, &header.payload)
    });

    // Lock-free path for stateless queries/commands unless an idempotency key is provided.
    if !is_store_local_route(header.kind, header.name)
        && !is_orchestrator_route(header.kind, header.name)
    {
        if let (Some(key), Some(digest)) =
            (header.idempotency_key.as_ref(), request_digest.as_ref())
        {
            let store_arc = registry.get_or_init_store(&header.store_id)?;
            let mgr = store_arc
                .lock()
                .map_err(|_| "internal_error: Store manager lock poisoned".to_string())?;
            if let Some(cached) = mgr.check_idempotency(key, digest)? {
                return Ok(cached);
            }
        }
        let response_json =
            dispatch_parsed(&parsed).map_err(|e| format!("{}: {}", e.code, e.message))?;
        if let (Some(key), Some(digest)) = (header.idempotency_key.as_deref(), request_digest) {
            registry.commit_executed_command(
                &header.store_id,
                header.kind,
                header.name,
                &header.payload,
                Some(key),
                Some(digest),
                &response_json,
                false,
            )?;
        }
        return Ok(response_json);
    }

    // Orchestrator routes check safety interlock under a brief lock, then run lock-free.
    if is_orchestrator_route(header.kind, header.name) {
        {
            let store_arc = registry.get_or_init_store(&header.store_id)?;
            let mgr = store_arc
                .lock()
                .map_err(|_| "internal_error: Store manager lock poisoned".to_string())?;
            if let (Some(key), Some(digest)) =
                (header.idempotency_key.as_ref(), request_digest.as_ref())
                && let Some(cached) = mgr.check_idempotency(key, digest)?
            {
                return Ok(cached);
            }
            if let Some(err) = mgr.safety_interlock_error() {
                return Err(format!("{}: {}", err.code, err.message));
            }
        }
        let response_json =
            dispatch_parsed(&parsed).map_err(|e| format!("{}: {}", e.code, e.message))?;
        if let (Some(key), Some(digest)) = (header.idempotency_key.as_deref(), request_digest) {
            registry.commit_executed_command(
                &header.store_id,
                header.kind,
                header.name,
                &header.payload,
                Some(key),
                Some(digest),
                &response_json,
                false,
            )?;
        }
        return Ok(response_json);
    }

    let record_history = !registry.is_replaying_wal();
    let (response_json, persist_payload, final_digest) = {
        let store_arc = registry.get_or_init_store(&header.store_id)?;
        let mut store_mgr = store_arc
            .lock()
            .map_err(|_| "internal_error: Store manager lock poisoned".to_string())?;
        if let (Some(key), Some(digest)) =
            (header.idempotency_key.as_ref(), request_digest.as_ref())
            && let Some(cached) = store_mgr.check_idempotency(key, digest)?
        {
            return Ok(cached);
        }
        let (resp, persist) =
            dispatch_on_store_manager(&mut store_mgr, &header, &parsed, record_history)?;
        let digest = if header.idempotency_key.is_some() || persist {
            request_digest.or_else(|| {
                Some(IdempotencyLedger::canonical_request_digest(
                    header.kind,
                    header.name,
                    &header.payload,
                ))
            })
        } else {
            None
        };
        (resp, persist, digest)
    };

    if header.idempotency_key.is_some() || persist_payload {
        let mut wal_payload_owned: Option<Value> = None;
        if persist_payload
            && header.name == "alarm.shelve"
            && header.payload.get("shelvedUntilMs").is_none()
            && let Ok(resp_val) = serde_json::from_str::<Value>(&response_json)
            && let Some(until_ms) = resp_val
                .get("payload")
                .and_then(|p| p.get("shelvedUntilMs"))
                .and_then(Value::as_u64)
            && let Some(mut obj) = header.payload.as_object().cloned()
        {
            obj.insert("shelvedUntilMs".to_string(), json!(until_ms));
            wal_payload_owned = Some(Value::Object(obj));
        }
        let wal_payload = wal_payload_owned.as_ref().unwrap_or(&header.payload);
        registry.commit_executed_command(
            &header.store_id,
            header.kind,
            header.name,
            wal_payload,
            header.idempotency_key.as_deref(),
            final_digest,
            &response_json,
            persist_payload,
        )?;
    }

    Ok(response_json)
}

/// Dispatches an envelope against a single `DriverManager` (single-store convenience API).
pub fn dispatch_envelope(
    driver_manager: &mut DriverManager,
    envelope_json: &str,
) -> Result<String, String> {
    if envelope_json.len() > MAX_MESSAGE_BYTES {
        return Err("invalid_message: Envelope exceeds 256 KB limit.".to_string());
    }
    let parsed: Value = serde_json::from_str(envelope_json)
        .map_err(|e| format!("invalid_message: Invalid JSON: {e}"))?;
    let header = parse_envelope_header(&parsed)?;

    let request_digest = header.idempotency_key.as_ref().map(|_| {
        IdempotencyLedger::canonical_request_digest(header.kind, header.name, &header.payload)
    });

    if let (Some(key), Some(digest)) = (header.idempotency_key.as_ref(), request_digest.as_ref())
        && let Some(cached) = driver_manager.check_idempotency(key, digest)?
    {
        return Ok(cached);
    }

    let (response_json, _persist) =
        dispatch_on_store_manager(driver_manager, &header, &parsed, true)?;

    if let (Some(key), Some(digest)) = (header.idempotency_key, request_digest) {
        driver_manager.record_idempotency(key, digest, &response_json)?;
    }

    Ok(response_json)
}

fn dispatch_on_store_manager(
    driver_manager: &mut DriverManager,
    header: &ParsedHeader<'_>,
    parsed: &Value,
    record_history: bool,
) -> Result<(String, bool), String> {
    let id = header.id;
    let kind = header.kind;
    let name = header.name;
    let payload = &header.payload;

    match (kind, name) {
        ("query", "device.list") => {
            let list = driver_manager.list_drivers();
            let drivers_json: Vec<Value> = list
                .into_iter()
                .map(|(driver_id, proto, status, tags)| {
                    let is_sim = proto.starts_with("simulator/");
                    json!({
                        "id": driver_id,
                        "protocol": proto,
                        "status": status,
                        "isSimulator": is_sim,
                        "tags": tags
                    })
                })
                .collect();
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "device.list.result",
                    "payload": {
                        "engine": { "status": "ready", "executionMode": "dry_run" },
                        "drivers": drivers_json.clone(),
                        "devices": drivers_json
                    },
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("query", "engine.overview") => {
            let list = driver_manager.list_drivers();
            let mut has_live_hardware = false;
            let mut has_simulator = false;
            let mut connected_count = 0_usize;
            let devices: Vec<Value> = list
                .into_iter()
                .map(|(driver_id, proto, status, tags)| {
                    let is_sim = proto.starts_with("simulator/");
                    if is_sim {
                        has_simulator = true;
                    } else {
                        has_live_hardware = true;
                    }
                    if matches!(status, DriverStatus::Connected) {
                        connected_count += 1;
                    }
                    json!({
                        "id": driver_id,
                        "protocol": proto,
                        "status": status,
                        "isSimulator": is_sim,
                        "safetyEstop": tags.get("safety.estop_active").and_then(|v| v.get("value")).and_then(Value::as_bool).unwrap_or(false),
                        "safetyDoorOpen": tags.get("safety.door_open").and_then(|v| v.get("value")).and_then(Value::as_bool).unwrap_or(false),
                    })
                })
                .collect();
            let operating_mode = match (has_live_hardware, has_simulator) {
                (true, true) => "mixed",
                (true, false) => "hardware",
                _ => "simulated",
            };
            let (alarm_summary, active_alarms) =
                driver_manager.telemetry().alarm_summary_and_active();
            let snf_buffered_count = driver_manager.telemetry().snf_buffered_count();
            let safety_interlock = driver_manager.safety_interlock_error();
            let slim_recipes = driver_manager.recipes().list_recipe_summaries(20);
            let recent_lots = driver_manager.recipes().list_lots(5);
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "engine.overview.result",
                    "payload": {
                        "engine": {
                            "status": "ready",
                            "executionMode": "dry_run",
                            "operatingMode": operating_mode,
                            "safetyInterlockActive": safety_interlock.is_some(),
                            "safetyInterlockCode": safety_interlock.as_ref().map(|e| e.code.as_str()),
                        },
                        "latestEventSeq": driver_manager.latest_event_seq(),
                        "deviceCount": devices.len(),
                        "connectedCount": connected_count,
                        "devices": devices,
                        "alarmSummary": alarm_summary,
                        "activeAlarms": active_alarms,
                        "ruleCount": driver_manager.list_rules().len(),
                        "recipeCount": driver_manager.recipes().len(),
                        "recipes": slim_recipes,
                        "recentLots": recent_lots,
                        "unsBindingCount": driver_manager.telemetry().list_uns_bindings().len(),
                        "badQualityTagCount": driver_manager.telemetry().bad_quality_count(),
                        "snfBufferedCount": snf_buffered_count,
                    },
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("query", "device.read_tag") => {
            let driver_id = payload
                .get("driverId")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing driverId".to_string())?;
            let tag = payload
                .get("tag")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing tag".to_string())?;
            let val = driver_manager
                .read_tag(driver_id, tag)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "device.read_tag.result",
                    "payload": { "driverId": driver_id, "tag": tag, "value": val },
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("query", "events.poll") => {
            let emitted = driver_manager.poll_all_events_internal(record_history);
            let since_seq = match payload.get("sinceSeq") {
                None | Some(Value::Null) => 0_u64,
                Some(v) => v.as_u64().ok_or_else(|| {
                    "invalid_parameter: sinceSeq must be a non-negative integer".to_string()
                })?,
            };
            let limit = match payload.get("limit") {
                None | Some(Value::Null) => 50_usize,
                Some(v) => {
                    let n = v.as_u64().ok_or_else(|| {
                        "invalid_parameter: limit must be an integer between 1 and 200".to_string()
                    })?;
                    if !(1..=200).contains(&n) {
                        return Err(
                            "invalid_parameter: limit must be between 1 and 200".to_string()
                        );
                    }
                    n as usize
                }
            };
            let events = driver_manager.query_events_since(since_seq, limit);
            let latest_seq = driver_manager.latest_event_seq();
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "events.poll.result",
                    "payload": {
                        "latestSeq": latest_seq,
                        "events": events,
                    },
                    "events": emitted
                })
                .to_string(),
                false,
            ))
        }
        ("query", "rule.list") => {
            let rules = driver_manager.list_rules();
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "rule.list.result",
                    "payload": {
                        "rules": rules,
                        "count": rules.len(),
                    },
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("command", "rule.upsert") => {
            let saved = driver_manager
                .upsert_rule(payload)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "rule.upsert.result",
                    "payload": saved,
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "rule.delete") => {
            let rule_id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing rule id".to_string())?;
            let deleted = driver_manager
                .delete_rule(rule_id)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "rule.delete.result",
                    "payload": { "id": rule_id.trim(), "deleted": deleted },
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("query", "uns.list") => {
            let bindings = driver_manager.telemetry().list_uns_bindings();
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "uns.list.result",
                    "payload": { "bindings": bindings, "count": bindings.len() },
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("command", "uns.bind_tag") => {
            let binding = driver_manager
                .telemetry_mut()
                .bind_uns_tag(payload)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "uns.bind_tag.result",
                    "payload": binding,
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "historian.record") => {
            let out = driver_manager
                .telemetry_mut()
                .record_explicit_sample(payload)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "historian.record.result",
                    "payload": out,
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("query", "historian.query") => {
            let uns_path = match payload.get("unsPath") {
                None | Some(Value::Null) => None,
                Some(v) => v
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        "invalid_parameter: unsPath must be a non-empty string".to_string()
                    })
                    .map(Some)?,
            };
            let since_seq = match payload.get("sinceSeq") {
                None | Some(Value::Null) => 0_u64,
                Some(v) => v.as_u64().ok_or_else(|| {
                    "invalid_parameter: sinceSeq must be a non-negative integer".to_string()
                })?,
            };
            let limit = match payload.get("limit") {
                None | Some(Value::Null) => 100_usize,
                Some(v) => {
                    let n = v.as_u64().ok_or_else(|| {
                        "invalid_parameter: limit must be an integer between 1 and 500".to_string()
                    })?;
                    if !(1..=500).contains(&n) {
                        return Err(
                            "invalid_parameter: limit must be between 1 and 500".to_string()
                        );
                    }
                    n as usize
                }
            };
            let out = driver_manager
                .telemetry()
                .query_historian(uns_path, since_seq, limit);
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "historian.query.result",
                    "payload": out,
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("command", "uns.check_watchdogs") => {
            let ref_now_ms = match payload.get("referenceNowMs") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.as_u64().ok_or_else(|| {
                    "invalid_parameter: referenceNowMs must be a non-negative integer".to_string()
                })?),
            };
            let out = driver_manager
                .telemetry_mut()
                .check_watchdogs(ref_now_ms)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "uns.check_watchdogs.result",
                    "payload": out,
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("query", "alarm.list") => {
            let out = driver_manager.telemetry().list_alarms();
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "alarm.list.result",
                    "payload": out,
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("command", "alarm.raise") => {
            let alarm = driver_manager
                .telemetry_mut()
                .raise_alarm(payload)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "alarm.raise.result",
                    "payload": alarm,
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "alarm.acknowledge") => {
            let alarm_id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing alarm id".to_string())?;
            let actor = payload
                .get("actor")
                .and_then(Value::as_str)
                .unwrap_or("operator");
            let alarm = driver_manager
                .telemetry_mut()
                .acknowledge_alarm(alarm_id, actor)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "alarm.acknowledge.result",
                    "payload": alarm,
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "alarm.shelve") => {
            let alarm_id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing alarm id".to_string())?;
            let actor = payload
                .get("actor")
                .and_then(Value::as_str)
                .unwrap_or("operator");
            let duration_sec = match payload.get("durationSec") {
                None | Some(Value::Null) => 900_u64,
                Some(v) => v.as_u64().ok_or_else(|| {
                    "invalid_parameter: durationSec must be a positive integer".to_string()
                })?,
            };
            let explicit_until_ms = if record_history {
                None
            } else {
                payload.get("shelvedUntilMs").and_then(Value::as_u64)
            };
            let alarm = driver_manager
                .telemetry_mut()
                .shelve_alarm_at(alarm_id, actor, duration_sec, explicit_until_ms)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "alarm.shelve.result",
                    "payload": alarm,
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "alarm.clear") => {
            let alarm_id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing alarm id".to_string())?;
            let alarm = driver_manager
                .telemetry_mut()
                .clear_alarm(alarm_id)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "alarm.clear.result",
                    "payload": alarm,
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("query", "snf.peek") => {
            let limit = match payload.get("limit") {
                None | Some(Value::Null) => 100_usize,
                Some(v) => {
                    let n = v.as_u64().ok_or_else(|| {
                        "invalid_parameter: limit must be an integer between 1 and 200".to_string()
                    })?;
                    if !(1..=200).contains(&n) {
                        return Err(
                            "invalid_parameter: limit must be between 1 and 200".to_string()
                        );
                    }
                    n as usize
                }
            };
            let out = driver_manager.telemetry().peek_snf(limit);
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "snf.peek.result",
                    "payload": out,
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("query", "recipe.list") => {
            let recipes = driver_manager.recipes().list_recipes();
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "recipe.list.result",
                    "payload": { "recipes": recipes, "count": recipes.len() },
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("command", "recipe.upsert") => {
            let saved = driver_manager
                .recipes_mut()
                .upsert_recipe(payload)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "recipe.upsert.result",
                    "payload": saved,
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "recipe.delete") => {
            let recipe_id = payload
                .get("id")
                .or_else(|| payload.get("recipeId"))
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing recipe id".to_string())?;
            let deleted = driver_manager
                .recipes_mut()
                .delete_recipe(recipe_id)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "recipe.delete.result",
                    "payload": { "id": recipe_id.trim(), "deleted": deleted },
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "recipe.execute") => {
            let recipe_id = payload
                .get("recipeId")
                .or_else(|| payload.get("id"))
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing recipeId".to_string())?;
            let lot_id = payload
                .get("lotId")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing lotId".to_string())?;
            let actor = payload
                .get("actor")
                .and_then(Value::as_str)
                .unwrap_or("operator");
            let dry_run_only = payload
                .get("dryRunOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let out = driver_manager
                .execute_recipe(recipe_id, lot_id, actor, dry_run_only)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            let events = if dry_run_only {
                Vec::new()
            } else {
                driver_manager.poll_all_events_internal(record_history)
            };
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "recipe.execute.result",
                    "payload": out,
                    "events": events
                })
                .to_string(),
                false,
            ))
        }
        ("query", "lot.list") => {
            let limit = match payload.get("limit") {
                None | Some(Value::Null) => 50_usize,
                Some(v) => {
                    let n = v.as_u64().ok_or_else(|| {
                        "invalid_parameter: limit must be an integer between 1 and 200".to_string()
                    })?;
                    if !(1..=200).contains(&n) {
                        return Err(
                            "invalid_parameter: limit must be between 1 and 200".to_string()
                        );
                    }
                    n as usize
                }
            };
            let lots = driver_manager.recipes().list_lots(limit);
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "lot.list.result",
                    "payload": { "lots": lots, "count": lots.len() },
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("command", "analytics.evaluate_spc") => {
            let mut effective_payload = payload.clone();
            if effective_payload.get("samples").is_none()
                && let Some(uns_path) = effective_payload
                    .get("unsPath")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            {
                let limit = match effective_payload.get("limit") {
                    None | Some(Value::Null) => 100_usize,
                    Some(v) => {
                        let n = v.as_u64().ok_or_else(|| {
                            "invalid_parameter: limit must be an integer between 1 and 500"
                                .to_string()
                        })?;
                        if !(1..=500).contains(&n) {
                            return Err(
                                "invalid_parameter: limit must be between 1 and 500".to_string()
                            );
                        }
                        n as usize
                    }
                };
                let sample_unit = effective_payload
                    .get("sampleUnit")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("unit");
                if !matches!(sample_unit, "unit" | "milli") {
                    return Err(
                        "invalid_parameter: sampleUnit must be 'unit' or 'milli'".to_string()
                    );
                }
                let pulled = driver_manager
                    .telemetry()
                    .historian_samples_for_spc(&uns_path, limit, sample_unit)
                    .map_err(|e| format!("{}: {}", e.code, e.message))?;
                if let Some(obj) = effective_payload.as_object_mut() {
                    obj.insert("samples".to_string(), json!(pulled));
                    if !obj.contains_key("metricName") {
                        let metric = uns_path.trim().rsplit('/').next().unwrap_or("uns_metric");
                        obj.insert("metricName".to_string(), json!(metric));
                    }
                }
            }
            let evaluated = analytics::evaluate_spc_and_predictive_drift(&effective_payload)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "analytics.evaluate_spc.result",
                    "payload": evaluated,
                    "events": [{
                        "version": 1,
                        "id": format!("{id}.completed"),
                        "kind": "event",
                        "name": "analytics.evaluate_spc.completed",
                        "payload": {
                            "metricName": evaluated["metricName"],
                            "healthStatus": evaluated["healthStatus"],
                            "capabilityGrade": evaluated["capabilityGrade"],
                        },
                    }]
                })
                .to_string(),
                false,
            ))
        }
        ("query" | "command", "analytics.reliability") => {
            let mut input = json!({
                "alarms": driver_manager.telemetry().all_alarms(),
                "safetyInterlockActive": driver_manager.safety_interlock_error().is_some(),
            });
            if let (Some(dst), Some(src)) = (input.as_object_mut(), payload.as_object()) {
                for key in ["windowMs", "downtimeCostVndPerMinute"] {
                    if let Some(v) = src.get(key) {
                        dst.insert(key.to_string(), v.clone());
                    }
                }
            }
            let report = analytics::evaluate_reliability_kpis(&input)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "analytics.reliability.result",
                    "payload": report,
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("command", "snf.ack") => {
            let up_to_seq = payload
                .get("upToSeq")
                .and_then(Value::as_u64)
                .ok_or_else(|| "invalid_parameter: Missing upToSeq".to_string())?;
            let out = driver_manager.telemetry_mut().ack_snf(up_to_seq);
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "snf.ack.result",
                    "payload": out,
                    "events": []
                })
                .to_string(),
                false,
            ))
        }
        ("command", "driver.register_profile") => {
            let info = driver_manager
                .register_profile(payload)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "driver.register_profile.result",
                    "payload": info,
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "driver.connect") => {
            let driver_id = payload
                .get("driverId")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing driverId".to_string())?;
            let status = driver_manager
                .connect_driver(driver_id)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "driver.connect.result",
                    "payload": { "driverId": driver_id, "status": status },
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "driver.disconnect") => {
            let driver_id = payload
                .get("driverId")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing driverId".to_string())?;
            let status = driver_manager
                .disconnect_driver(driver_id)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "driver.disconnect.result",
                    "payload": { "driverId": driver_id, "status": status },
                    "events": []
                })
                .to_string(),
                true,
            ))
        }
        ("command", "device.write_tag") => {
            let driver_id = payload
                .get("driverId")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing driverId".to_string())?;
            let tag = payload
                .get("tag")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing tag".to_string())?;
            let raw_val = payload
                .get("value")
                .ok_or_else(|| "invalid_message: Missing value".to_string())?;
            let tag_val = parse_tag_value(raw_val)?;

            driver_manager
                .write_tag(driver_id, tag, &tag_val)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            let events = driver_manager.poll_driver_events(driver_id, record_history);

            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "device.write_tag.result",
                    "payload": { "driverId": driver_id, "tag": tag, "status": "written" },
                    "events": events
                })
                .to_string(),
                true,
            ))
        }
        ("command", "device.command") => {
            let driver_id = payload
                .get("driverId")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing driverId".to_string())?;
            let cmd = payload
                .get("command")
                .and_then(Value::as_str)
                .ok_or_else(|| "invalid_message: Missing command".to_string())?;
            let params = payload.get("params").cloned().unwrap_or(json!({}));

            let res = driver_manager
                .execute_command(driver_id, cmd, &params)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            let events = if driver_id == "*" {
                driver_manager.poll_all_events_internal(record_history)
            } else {
                driver_manager.poll_driver_events(driver_id, record_history)
            };

            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "device.command.result",
                    "payload": res,
                    "events": events
                })
                .to_string(),
                true,
            ))
        }
        ("command", "safety.estop_all") => {
            let action = match payload.get("action") {
                None | Some(Value::Null) => "trip",
                Some(Value::String(s)) => s.as_str(),
                Some(_) => {
                    return Err(
                        "invalid_parameter: Safety 'action' must be a string ('trip' or 'reset')"
                            .to_string(),
                    );
                }
            };
            let reason = match payload.get("reason") {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) => Some(s.as_str()),
                Some(_) => {
                    return Err("invalid_parameter: Safety 'reason' must be a string".to_string());
                }
            };
            let res = driver_manager
                .execute_safety_all(action, reason)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            let events = driver_manager.poll_all_events_internal(record_history);

            Ok((
                json!({
                    "version": 1,
                    "id": id,
                    "kind": "result",
                    "name": "safety.estop_all.result",
                    "payload": res,
                    "events": events
                })
                .to_string(),
                true,
            ))
        }
        ("command", "orchestrator.run_automotive" | "orchestrator.run_dag") => {
            if let Some(err) = driver_manager.safety_interlock_error() {
                return Err(format!("{}: {}", err.code, err.message));
            }
            Ok((
                dispatch_parsed(parsed).map_err(|e| format!("{}: {}", e.code, e.message))?,
                false,
            ))
        }
        _ => Ok((
            dispatch_parsed(parsed).map_err(|e| format!("{}: {}", e.code, e.message))?,
            false,
        )),
    }
}
