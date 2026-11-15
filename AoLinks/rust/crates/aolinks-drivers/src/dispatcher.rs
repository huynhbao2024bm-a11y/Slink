use crate::manager::DriverManager;
use crate::types::{DriverError, TagValue};
use aolinks_core::dispatch_json;
use serde_json::{json, Value};

pub fn dispatch_envelope(
    driver_manager: &mut DriverManager,
    envelope_json: &str,
) -> Result<String, String> {
    let parsed: Value = serde_json::from_str(envelope_json)
        .map_err(|e| format!("invalid_message: Invalid JSON: {e}"))?;

    let version = parsed.get("version").and_then(Value::as_u64).unwrap_or(0);
    if version != 1 {
        return Err("invalid_message: Unsupported envelope version".to_string());
    }

    let id = parsed
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_message: Missing message id".to_string())?;
    let kind = parsed
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_message: Missing message kind".to_string())?;
    let name = parsed
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_message: Missing message name".to_string())?;
    let payload = parsed.get("payload").cloned().unwrap_or(Value::Null);

    match (kind, name) {
        ("query", "device.list") => {
            let list = driver_manager.list_drivers();
            let drivers_json: Vec<Value> = list
                .into_iter()
                .map(|(id, proto, status, tags)| {
                    json!({ "id": id, "protocol": proto, "status": status, "tags": tags })
                })
                .collect();
            Ok(json!({
                "version": 1,
                "id": id,
                "kind": "result",
                "name": "device.list.result",
                "payload": {
                    "drivers": drivers_json.clone(),
                    "devices": drivers_json
                },
                "events": []
            })
            .to_string())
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
            Ok(json!({
                "version": 1,
                "id": id,
                "kind": "result",
                "name": "device.read_tag.result",
                "payload": { "driverId": driver_id, "tag": tag, "value": val },
                "events": []
            })
            .to_string())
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

            let tag_val = if let Some(b) = raw_val.as_bool() {
                TagValue::Bool(b)
            } else if let Some(i) = raw_val.as_i64() {
                TagValue::Int(i)
            } else if let Some(f) = raw_val.as_f64() {
                TagValue::Float(f)
            } else if let Some(s) = raw_val.as_str() {
                TagValue::String(s.to_string())
            } else {
                TagValue::String(raw_val.to_string())
            };

            driver_manager
                .write_tag(driver_id, tag, &tag_val)
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            let events = driver_manager.poll_all_events();

            Ok(json!({
                "version": 1,
                "id": id,
                "kind": "result",
                "name": "device.write_tag.result",
                "payload": { "driverId": driver_id, "tag": tag, "status": "written" },
                "events": events
            })
            .to_string())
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
            let events = driver_manager.poll_all_events();

            Ok(json!({
                "version": 1,
                "id": id,
                "kind": "result",
                "name": "device.command.result",
                "payload": res,
                "events": events
            })
            .to_string())
        }
        ("query", "orchestrator.blueprint") => {
            dispatch_json(envelope_json).map_err(|e| format!("{}: {}", e.code, e.message))
        }
        ("command", "orchestrator.run_automotive") => {
            if driver_manager.has_emergency_stop() {
                let err = DriverError::emergency_stop_active();
                return Err(format!("{}: {}", err.code, err.message));
            }
            dispatch_json(envelope_json).map_err(|e| format!("{}: {}", e.code, e.message))
        }
        _ => {
            dispatch_json(envelope_json).map_err(|e| format!("{}: {}", e.code, e.message))
        }
    }
}
