use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

pub mod analytics;
pub mod orchestrator;

const MAX_MESSAGE_BYTES: usize = 256 * 1024;
const MAX_SAFE_INTEGER: i128 = 9_007_199_254_740_991;
const MAX_CONDITIONS: usize = 100;
const MAX_ACTIONS: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DispatchError {
    pub code: &'static str,
    pub message: String,
}

impl DispatchError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: "invalid_message",
            message: message.into(),
        }
    }
}

type DispatchResult<T> = Result<T, DispatchError>;
type ConditionSpec = (Vec<String>, String, Option<Value>);

fn is_record(value: &Value) -> bool {
    value.is_object()
}

fn identifier(value: &str, max_length: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_length
        && value.chars().enumerate().all(|(index, ch)| {
            ch.is_ascii_alphanumeric() || (index > 0 && matches!(ch, '.' | '_' | ':' | '-'))
        })
}

fn required_string<'a>(value: &'a Value, key: &str, message: &str) -> DispatchResult<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| DispatchError::invalid(message))
}

fn workflow_conditions(workflow: &Value) -> DispatchResult<Vec<ConditionSpec>> {
    let conditions = workflow
        .get("conditions")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let conditions = conditions
        .as_array()
        .ok_or_else(|| DispatchError::invalid("Workflow conditions phải là một danh sách."))?;
    if conditions.len() > MAX_CONDITIONS {
        return Err(DispatchError::invalid("Workflow cần tối đa 100 điều kiện."));
    }

    conditions
        .iter()
        .map(|condition| {
            if !is_record(condition) {
                return Err(DispatchError::invalid(
                    "Một điều kiện hoặc phép so sánh không hợp lệ.",
                ));
            }
            let path = required_string(condition, "path", "Đường dẫn điều kiện không hợp lệ.")?;
            if path.len() > 240 {
                return Err(DispatchError::invalid("Đường dẫn điều kiện không hợp lệ."));
            }
            let segments: Vec<String> = path.split('.').map(str::to_owned).collect();
            if segments.len() > 16
                || segments.iter().any(|segment| {
                    segment.is_empty()
                        || matches!(segment.as_str(), "__proto__" | "prototype" | "constructor")
                })
            {
                return Err(DispatchError::invalid(
                    "Đường dẫn điều kiện chứa phần không được hỗ trợ.",
                ));
            }
            let operator = required_string(
                condition,
                "operator",
                "Một điều kiện hoặc phép so sánh không hợp lệ.",
            )?;
            if !matches!(
                operator,
                "equals"
                    | "not_equals"
                    | "exists"
                    | "greater_than"
                    | "less_than"
                    | "greater_or_equal"
                    | "less_or_equal"
                    | "within_range"
                    | "contains"
            ) {
                return Err(DispatchError::invalid(
                    "Một điều kiện hoặc phép so sánh không hợp lệ.",
                ));
            }
            let expected = condition.get("value").cloned();
            if operator == "exists" && !expected.as_ref().is_some_and(Value::is_boolean) {
                return Err(DispatchError::invalid(
                    "Điều kiện exists cần giá trị true hoặc false.",
                ));
            }
            if matches!(
                operator,
                "greater_than" | "less_than" | "greater_or_equal" | "less_or_equal"
            ) && expected.as_ref().and_then(safe_integer).is_none()
            {
                return Err(DispatchError::invalid(
                    "Điều kiện so sánh số cần một số nguyên chính xác.",
                ));
            }
            if operator == "within_range" {
                let range_valid = expected.as_ref().and_then(|v| {
                    let obj = v.as_object()?;
                    let min = safe_integer(obj.get("min")?)?;
                    let max = safe_integer(obj.get("max")?)?;
                    (min <= max).then_some(())
                });
                if range_valid.is_none() {
                    return Err(DispatchError::invalid(
                        "Điều kiện within_range cần đối tượng { min, max } nguyên với min <= max.",
                    ));
                }
            }
            if operator != "exists" && expected.is_none() {
                return Err(DispatchError::invalid("Giá trị điều kiện không hợp lệ."));
            }
            Ok((segments, operator.to_owned(), expected))
        })
        .collect()
}

fn workflow_actions(workflow: &Value) -> DispatchResult<Vec<(String, String)>> {
    let actions = workflow
        .get("actions")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let actions = actions
        .as_array()
        .ok_or_else(|| DispatchError::invalid("Workflow actions phải là một danh sách."))?;
    if actions.len() > MAX_ACTIONS {
        return Err(DispatchError::invalid("Workflow cần tối đa 50 hành động."));
    }

    let mut ids = BTreeSet::new();
    actions
        .iter()
        .enumerate()
        .map(|(index, action)| {
            if !is_record(action) {
                return Err(DispatchError::invalid(format!(
                    "Hành động thứ {} không hợp lệ.",
                    index + 1
                )));
            }
            let id = required_string(action, "id", "Mã hành động không hợp lệ.")?;
            let action_type = required_string(action, "type", "Loại hành động không hợp lệ.")?;
            if !identifier(id, 80)
                || action_type.is_empty()
                || action_type.len() > 80
                || !action_type.chars().enumerate().all(|(position, ch)| {
                    if position == 0 {
                        ch.is_ascii_lowercase()
                    } else {
                        ch.is_ascii_lowercase()
                            || ch.is_ascii_digit()
                            || matches!(ch, '_' | '.' | '-')
                    }
                })
            {
                return Err(DispatchError::invalid(format!(
                    "Hành động thứ {} không hợp lệ.",
                    index + 1
                )));
            }
            if !ids.insert(id.to_owned()) {
                return Err(DispatchError::invalid(
                    "Mã hành động phải là duy nhất trong workflow.",
                ));
            }
            Ok((id.to_owned(), action_type.to_owned()))
        })
        .collect()
}

fn safe_integer(value: &Value) -> Option<i128> {
    if let Some(number) = value.as_i64() {
        let number = i128::from(number);
        return (number.abs() <= MAX_SAFE_INTEGER).then_some(number);
    }
    value.as_u64().and_then(|number| {
        let number = i128::from(number);
        (number <= MAX_SAFE_INTEGER).then_some(number)
    })
}

fn read_path<'a>(root: &'a Value, path: &[String]) -> Option<&'a Value> {
    let mut current = root;
    for segment in path {
        current = current.as_object()?.get(segment)?;
    }
    Some(current)
}

fn condition_matches(condition: &ConditionSpec, event: &Value) -> bool {
    let actual = read_path(event, &condition.0);
    let expected = condition.2.as_ref();
    match condition.1.as_str() {
        "exists" => actual.is_some() == expected.and_then(Value::as_bool).unwrap_or(false),
        "equals" => actual
            .zip(expected)
            .is_some_and(|(left, right)| left == right),
        "not_equals" => actual
            .zip(expected)
            .is_some_and(|(left, right)| left != right),
        "contains" => match actual.zip(expected) {
            Some((Value::String(haystack), Value::String(needle))) => haystack.contains(needle),
            Some((Value::Array(items), needle)) => items.contains(needle),
            _ => false,
        },
        "greater_than" => actual
            .and_then(safe_integer)
            .zip(expected.and_then(safe_integer))
            .is_some_and(|(left, right)| left > right),
        "less_than" => actual
            .and_then(safe_integer)
            .zip(expected.and_then(safe_integer))
            .is_some_and(|(left, right)| left < right),
        "greater_or_equal" => actual
            .and_then(safe_integer)
            .zip(expected.and_then(safe_integer))
            .is_some_and(|(left, right)| left >= right),
        "less_or_equal" => actual
            .and_then(safe_integer)
            .zip(expected.and_then(safe_integer))
            .is_some_and(|(left, right)| left <= right),
        "within_range" => actual.and_then(safe_integer).is_some_and(|left| {
            expected
                .and_then(|v| {
                    let obj = v.as_object()?;
                    let min = safe_integer(obj.get("min")?)?;
                    let max = safe_integer(obj.get("max")?)?;
                    Some(left >= min && left <= max)
                })
                .unwrap_or(false)
        }),
        _ => false,
    }
}

fn evaluate_dry_run(workflow: Value, event: Value) -> DispatchResult<Value> {
    if !is_record(&workflow) {
        return Err(DispatchError::invalid(
            "Workflow phải là một đối tượng JSON.",
        ));
    }
    if !is_record(&event) {
        return Err(DispatchError::invalid(
            "Sự kiện phải là một đối tượng JSON.",
        ));
    }
    let workflow_id = required_string(&workflow, "id", "Mã workflow không hợp lệ.")?;
    let workflow_name = required_string(&workflow, "name", "Tên workflow không hợp lệ.")?.trim();
    let trigger_type = workflow
        .get("trigger")
        .and_then(Value::as_object)
        .and_then(|trigger| trigger.get("type"))
        .and_then(Value::as_str)
        .ok_or_else(|| DispatchError::invalid("Loại sự kiện kích hoạt không hợp lệ."))?;
    let event_type = required_string(&event, "type", "Loại sự kiện không hợp lệ.")?;
    if !identifier(workflow_id, 80) || workflow_name.is_empty() || workflow_name.len() > 120 {
        return Err(DispatchError::invalid(
            "Mã workflow hoặc tên workflow không hợp lệ.",
        ));
    }
    if !identifier(trigger_type, 80) || !identifier(event_type, 80) {
        return Err(DispatchError::invalid("Loại sự kiện không hợp lệ."));
    }
    if event.get("data").is_some_and(|data| !data.is_object()) {
        return Err(DispatchError::invalid(
            "Dữ liệu sự kiện phải là một đối tượng JSON.",
        ));
    }

    let conditions = workflow_conditions(&workflow)?;
    let actions = workflow_actions(&workflow)?;
    let trigger_matches = trigger_type == event_type;
    let condition_results: Vec<Value> = if trigger_matches {
        conditions
            .iter()
            .enumerate()
            .map(|(index, condition)| {
                json!({ "index": index, "matched": condition_matches(condition, &event) })
            })
            .collect()
    } else {
        Vec::new()
    };
    let matched = trigger_matches
        && condition_results
            .iter()
            .all(|condition| condition.get("matched").and_then(Value::as_bool) == Some(true));
    let planned_actions: Vec<Value> = if matched {
        actions
            .iter()
            .map(|(id, action_type)| json!({ "id": id, "type": action_type, "executed": false }))
            .collect()
    } else {
        Vec::new()
    };

    let mut result = Map::new();
    result.insert("mode".to_owned(), json!("dry_run"));
    result.insert(
        "status".to_owned(),
        json!(if matched { "matched" } else { "not_matched" }),
    );
    result.insert(
        "workflow".to_owned(),
        json!({ "id": workflow_id, "name": workflow_name }),
    );
    result.insert("eventType".to_owned(), json!(event_type));
    result.insert("triggerMatched".to_owned(), json!(trigger_matches));
    result.insert("conditions".to_owned(), Value::Array(condition_results));
    result.insert("plannedActions".to_owned(), Value::Array(planned_actions));
    result.insert("sideEffects".to_owned(), json!(false));
    Ok(Value::Object(result))
}

pub fn dispatch_json(message_json: &str) -> DispatchResult<String> {
    if message_json.len() > MAX_MESSAGE_BYTES {
        return Err(DispatchError::invalid("Thông điệp vượt giới hạn 256 KB."));
    }
    let message: Value = serde_json::from_str(message_json)
        .map_err(|_| DispatchError::invalid("Thông điệp phải là JSON hợp lệ."))?;
    dispatch_parsed(&message)
}

/// Dispatches an already-parsed envelope JSON object without double JSON decoding.
pub fn dispatch_parsed(message: &Value) -> DispatchResult<String> {
    if !is_record(message) {
        return Err(DispatchError::invalid(
            "Thông điệp phải là một đối tượng JSON.",
        ));
    }
    if message.get("version").and_then(Value::as_u64) != Some(1) {
        return Err(DispatchError::invalid(
            "Phiên bản hợp đồng AoLinks không được hỗ trợ.",
        ));
    }
    let message_id = required_string(message, "id", "Thiếu mã thông điệp.")?;
    let kind = required_string(message, "kind", "Loại thông điệp không hợp lệ.")?;
    let name = required_string(message, "name", "Tên thông điệp không hợp lệ.")?;
    let payload = message
        .get("payload")
        .ok_or_else(|| DispatchError::invalid("Thông điệp thiếu payload."))?;
    if !identifier(message_id, 120) {
        return Err(DispatchError::invalid("Mã thông điệp không hợp lệ."));
    }

    let (result_name, result_payload, emitted_events) = match (kind, name) {
        ("query", "engine.health") => (
            "engine.health.result",
            json!({ "status": "ready", "executionMode": "dry_run" }),
            Vec::new(),
        ),
        ("query", "orchestrator.blueprint") => (
            "orchestrator.blueprint.result",
            orchestrator::automotive_blueprint_value()?,
            Vec::new(),
        ),
        ("command", "orchestrator.run_automotive" | "orchestrator.run_dag") => {
            let evaluated = if name == "orchestrator.run_dag" {
                orchestrator::run_custom_dag_batch(payload)?
            } else {
                orchestrator::run_automotive_batch(payload)?
            };
            let prefix = name;
            let event_id = format!("{message_id}.completed");
            let event_name = if evaluated["status"] == "aborted" {
                format!("{prefix}.aborted")
            } else {
                format!("{prefix}.completed")
            };
            let output_event = json!({
                "version": 1,
                "id": event_id,
                "kind": "event",
                "name": event_name,
                "payload": {
                    "pipelineId": evaluated["pipelineId"],
                    "mode": evaluated["mode"],
                    "status": evaluated["status"],
                    "packmlState": evaluated["packmlState"],
                    "requestedRuns": evaluated["requestedRuns"],
                    "completedVehicles": evaluated["completedVehicles"],
                    "maxRepeatabilityError": evaluated["maxRepeatabilityError"],
                    "zeroDriftVerified": evaluated["zeroDriftVerified"],
                    "withinToleranceAllRuns": evaluated["withinToleranceAllRuns"],
                    "referenceDigest": evaluated["referenceDigest"],
                    "abortedAtStation": evaluated["abortedAtStation"],
                },
            });
            let result_name = if name == "orchestrator.run_dag" {
                "orchestrator.run_dag.result"
            } else {
                "orchestrator.run_automotive.result"
            };
            (result_name, evaluated, vec![output_event])
        }
        ("command", "workflow.dry_run" | "workflow.evaluate_device_event") => {
            let workflow = payload
                .get("workflow")
                .cloned()
                .ok_or_else(|| DispatchError::invalid("Thông điệp thiếu workflow."))?;
            let event = payload
                .get("event")
                .cloned()
                .ok_or_else(|| DispatchError::invalid("Thông điệp thiếu event."))?;
            let evaluated = evaluate_dry_run(workflow, event)?;
            let workflow_id = evaluated["workflow"]["id"]
                .as_str()
                .ok_or_else(|| DispatchError::invalid("Mã workflow không hợp lệ."))?;
            let event_id = format!("{message_id}.completed");
            let event_data = json!({
                "workflowId": workflow_id,
                "eventType": evaluated["eventType"],
                "status": evaluated["status"],
                "mode": "dry_run",
            });
            let output_event = json!({
                "version": 1,
                "id": event_id,
                "kind": "event",
                "name": if name == "workflow.evaluate_device_event" {
                    "workflow.evaluate_device_event.completed"
                } else {
                    "workflow.dry_run.completed"
                },
                "payload": event_data,
            });
            let result_name = if name == "workflow.evaluate_device_event" {
                "workflow.evaluate_device_event.result"
            } else {
                "workflow.dry_run.result"
            };
            (result_name, evaluated, vec![output_event])
        }
        ("command", "analytics.evaluate_spc") => {
            let evaluated = analytics::evaluate_spc_and_predictive_drift(payload)?;
            let event_id = format!("{message_id}.completed");
            let output_event = json!({
                "version": 1,
                "id": event_id,
                "kind": "event",
                "name": "analytics.evaluate_spc.completed",
                "payload": {
                    "metricName": evaluated["metricName"],
                    "healthStatus": evaluated["healthStatus"],
                    "capabilityGrade": evaluated["capabilityGrade"],
                },
            });
            (
                "analytics.evaluate_spc.result",
                evaluated,
                vec![output_event],
            )
        }
        ("query" | "command", "analytics.reliability") => {
            let report = analytics::evaluate_reliability_kpis(payload)?;
            ("analytics.reliability.result", report, vec![])
        }
        ("command" | "query", _) => {
            return Err(DispatchError::invalid(
                "Lệnh hoặc truy vấn AoLinks không được hỗ trợ.",
            ));
        }
        _ => {
            return Err(DispatchError::invalid(
                "Loại thông điệp AoLinks không được hỗ trợ.",
            ));
        }
    };

    serde_json::to_string(&json!({
        "version": 1,
        "id": message_id,
        "kind": "result",
        "name": result_name,
        "payload": result_payload,
        "events": emitted_events,
    }))
    .map_err(|_| DispatchError::invalid("Không thể tạo phản hồi AoLinks."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command() -> Value {
        json!({
            "version": 1,
            "id": "request-001",
            "kind": "command",
            "name": "workflow.dry_run",
            "payload": {
                "workflow": {
                    "id": "high-value-order",
                    "name": "High value order",
                    "trigger": { "type": "order.created" },
                    "conditions": [{ "path": "data.totalVnd", "operator": "greater_than", "value": 10000 }],
                    "actions": [{ "id": "notify-owner", "type": "notification.preview", "config": { "secret": "not-returned" } }]
                },
                "event": { "type": "order.created", "data": { "totalVnd": 12000 } }
            }
        })
    }

    #[test]
    fn command_returns_result_and_completion_event_without_side_effects() {
        let response: Value =
            serde_json::from_str(&dispatch_json(&command().to_string()).unwrap()).unwrap();

        assert_eq!(response["version"], 1);
        assert_eq!(response["id"], "request-001");
        assert_eq!(response["kind"], "result");
        assert_eq!(response["name"], "workflow.dry_run.result");
        assert_eq!(response["payload"]["mode"], "dry_run");
        assert_eq!(response["payload"]["status"], "matched");
        assert_eq!(response["payload"]["sideEffects"], false);
        assert_eq!(response["payload"]["plannedActions"][0]["executed"], false);
        assert!(
            response["payload"]["plannedActions"][0]
                .get("config")
                .is_none()
        );
        assert_eq!(response["events"][0]["kind"], "event");
        assert_eq!(response["events"][0]["name"], "workflow.dry_run.completed");
    }

    #[test]
    fn health_query_uses_the_same_transport_neutral_envelope() {
        let query = json!({
            "version": 1,
            "id": "health-001",
            "kind": "query",
            "name": "engine.health",
            "payload": {}
        });
        let response: Value =
            serde_json::from_str(&dispatch_json(&query.to_string()).unwrap()).unwrap();

        assert_eq!(response["kind"], "result");
        assert_eq!(response["name"], "engine.health.result");
        assert_eq!(response["payload"]["executionMode"], "dry_run");
        assert_eq!(response["events"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn rejects_bad_contract_versions_and_unsafe_workflow_data() {
        let mut bad_version = command();
        bad_version["version"] = json!(2);
        assert_eq!(
            dispatch_json(&bad_version.to_string()).unwrap_err().code,
            "invalid_message"
        );

        let mut unsafe_command = command();
        unsafe_command["payload"]["workflow"]["conditions"][0]["path"] =
            json!("data.constructor.prototype");
        assert!(dispatch_json(&unsafe_command.to_string()).is_err());
    }

    #[test]
    fn evaluates_device_event_within_range_and_threshold_operators() {
        let msg = json!({
            "version": 1,
            "id": "evt-eval-1",
            "kind": "command",
            "name": "workflow.evaluate_device_event",
            "payload": {
                "workflow": {
                    "id": "scale-tolerance-gate",
                    "name": "Scale tolerance gate",
                    "trigger": { "type": "scale.weight_updated" },
                    "conditions": [
                        { "path": "data.weight_grams", "operator": "within_range", "value": { "min": 1000, "max": 2500 } },
                        { "path": "data.weight_grams", "operator": "greater_or_equal", "value": 1000 },
                        { "path": "data.weight_grams", "operator": "less_or_equal", "value": 2500 }
                    ],
                    "actions": [{ "id": "divert-lane-1", "type": "device.divert_preview" }]
                },
                "event": { "type": "scale.weight_updated", "data": { "weight_grams": 1500 } }
            }
        });
        let parsed: Value = serde_json::from_str(&dispatch_parsed(&msg).unwrap()).unwrap();
        assert_eq!(parsed["name"], "workflow.evaluate_device_event.result");
        assert_eq!(parsed["payload"]["status"], "matched");
        assert_eq!(
            parsed["events"][0]["name"],
            "workflow.evaluate_device_event.completed"
        );
    }
}
