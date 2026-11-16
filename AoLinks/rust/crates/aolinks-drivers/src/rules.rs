use crate::types::{DeviceEvent, DriverError, push_bounded_event};
use aolinks_core::dispatch_parsed;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub const MAX_RULES_PER_STORE: usize = 64;

fn default_true() -> bool {
    true
}

fn default_empty_object() -> Value {
    json!({})
}

fn valid_rule_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id.chars().enumerate().all(|(idx, ch)| {
            ch.is_ascii_alphanumeric() || (idx > 0 && matches!(ch, '_' | '-' | '.'))
        })
}

/// Deterministic event-to-action rule evaluated against device telemetry and events.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRule {
    pub id: String,
    pub name: String,
    pub event_type: String,
    #[serde(default)]
    pub conditions: Vec<Value>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub auto_actuate: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_driver_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_command: Option<String>,
    #[serde(default = "default_empty_object")]
    pub target_params: Value,
}

/// Bounded per-store rule registry backed by `aolinks-core` condition evaluation.
#[derive(Debug, Default)]
pub struct RuleRegistry {
    rules: BTreeMap<String, AutomationRule>,
}

impl RuleRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.rules.is_empty()
    }

    pub fn len(&self) -> usize {
        self.rules.len()
    }

    pub fn list(&self) -> Vec<AutomationRule> {
        self.rules.values().cloned().collect()
    }

    pub fn upsert(&mut self, spec: &Value) -> Result<AutomationRule, DriverError> {
        let obj = spec
            .as_object()
            .ok_or_else(|| DriverError::invalid_parameter("Rule payload must be a JSON object"))?;
        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| valid_rule_id(s))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid automation rule 'id'"))?;
        if !self.rules.contains_key(id) && self.rules.len() >= MAX_RULES_PER_STORE {
            return Err(DriverError::invalid_parameter(format!(
                "Store rule limit reached (max {MAX_RULES_PER_STORE})"
            )));
        }

        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 120)
            .ok_or_else(|| DriverError::invalid_parameter("Rule 'name' must be 1..=120 chars"))?;

        let event_type = obj
            .get("eventType")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| valid_rule_id(s))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid rule 'eventType'"))?;

        let conditions = match obj.get("conditions") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(arr)) => arr.clone(),
            Some(_) => {
                return Err(DriverError::invalid_parameter(
                    "Rule 'conditions' must be a JSON array",
                ));
            }
        };

        let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        let auto_actuate = obj
            .get("autoActuate")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let target_driver_id = obj
            .get("targetDriverId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let target_command = obj
            .get("targetCommand")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let target_params = match obj.get("targetParams") {
            None | Some(Value::Null) => json!({}),
            Some(v) if v.is_object() => v.clone(),
            Some(_) => {
                return Err(DriverError::invalid_parameter(
                    "Rule 'targetParams' must be a JSON object",
                ));
            }
        };

        if let Some(ref driver_id) = target_driver_id
            && !valid_rule_id(driver_id)
        {
            return Err(DriverError::invalid_parameter(
                "Invalid rule 'targetDriverId'",
            ));
        }
        if let Some(ref cmd) = target_command {
            if !valid_rule_id(cmd) {
                return Err(DriverError::invalid_parameter(
                    "Invalid rule 'targetCommand'",
                ));
            }
            if matches!(cmd.as_str(), "reset_estop" | "close_safety_door") {
                return Err(DriverError::interlock_open(
                    "Automation rules are prohibited from resetting hardware safety interlocks.",
                ));
            }
        }
        if auto_actuate && (target_driver_id.is_none() || target_command.is_none()) {
            return Err(DriverError::invalid_parameter(
                "autoActuate=true requires both 'targetDriverId' and 'targetCommand'",
            ));
        }

        // Validate conditions via aolinks-core evaluator (single source of truth for operators)
        let validation_probe = json!({
            "version": 1,
            "id": format!("rule-validate-{id}"),
            "kind": "command",
            "name": "workflow.evaluate_device_event",
            "payload": {
                "workflow": {
                    "id": id,
                    "name": name,
                    "trigger": { "type": event_type },
                    "conditions": conditions,
                    "actions": []
                },
                "event": {
                    "type": event_type,
                    "data": {}
                }
            }
        });
        dispatch_parsed(&validation_probe).map_err(|e| {
            DriverError::invalid_parameter(format!("Invalid rule condition: {}", e.message))
        })?;

        let rule = AutomationRule {
            id: id.to_string(),
            name: name.to_string(),
            event_type: event_type.to_string(),
            conditions,
            enabled,
            auto_actuate,
            target_driver_id,
            target_command,
            target_params,
        };
        self.rules.insert(rule.id.clone(), rule.clone());
        Ok(rule)
    }

    pub fn delete(&mut self, rule_id: &str) -> Result<bool, DriverError> {
        let trimmed = rule_id.trim();
        if !valid_rule_id(trimmed) {
            return Err(DriverError::invalid_parameter("Invalid rule 'id'"));
        }
        Ok(self.rules.remove(trimmed).is_some())
    }

    pub fn matching_rules_for(&self, event_type: &str) -> Vec<AutomationRule> {
        self.rules
            .values()
            .filter(|r| r.enabled && r.event_type == event_type)
            .cloned()
            .collect()
    }

    pub fn evaluate_event(rule: &AutomationRule, event: &DeviceEvent) -> Result<bool, String> {
        let mut data_map = match event.payload.as_object() {
            Some(obj) => obj.clone(),
            None => {
                let mut m = serde_json::Map::new();
                if !event.payload.is_null() {
                    m.insert("value".to_string(), event.payload.clone());
                }
                m
            }
        };
        data_map
            .entry("deviceId".to_string())
            .or_insert_with(|| json!(event.device_id));
        if let Some(ref tag) = event.tag {
            data_map
                .entry("tag".to_string())
                .or_insert_with(|| json!(tag));
        }
        if !data_map.contains_key("value")
            && let Some(ref tv) = event.value
        {
            let tv_json = match tv {
                crate::types::TagValue::Bool(b) => json!(b),
                crate::types::TagValue::Int(i) => json!(i),
                crate::types::TagValue::Float(f) => json!(f),
                crate::types::TagValue::String(s) => json!(s),
                crate::types::TagValue::Bytes(b) => json!(b.len()),
            };
            data_map.insert("value".to_string(), tv_json);
        }

        let probe = json!({
            "version": 1,
            "id": format!("rule-eval-{}", rule.id),
            "kind": "command",
            "name": "workflow.evaluate_device_event",
            "payload": {
                "workflow": {
                    "id": rule.id,
                    "name": rule.name,
                    "trigger": { "type": rule.event_type },
                    "conditions": rule.conditions,
                    "actions": []
                },
                "event": {
                    "type": event.event_type,
                    "data": Value::Object(data_map)
                }
            }
        });
        let raw = dispatch_parsed(&probe).map_err(|e| format!("{}: {}", e.code, e.message))?;
        let parsed: Value =
            serde_json::from_str(&raw).map_err(|e| format!("internal_error: {e}"))?;
        Ok(parsed["payload"]["status"] == "matched")
    }
}

pub fn make_rule_event(
    event_seq: &mut u64,
    rule: &AutomationRule,
    event_type: &str,
    payload: Value,
) -> DeviceEvent {
    let mut tmp = std::collections::VecDeque::new();
    push_bounded_event(
        &mut tmp,
        event_seq,
        &format!("rule:{}", rule.id),
        event_type,
        Some(rule.id.clone()),
        None,
        payload,
    );
    tmp.pop_front().expect("push_bounded_event pushes 1 item")
}
