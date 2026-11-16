use crate::types::{DriverError, TagValue, now_ms};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, VecDeque};

pub const MAX_UNS_BINDINGS: usize = 256;
pub const MAX_HISTORIAN_SAMPLES: usize = 4_096;
pub const MAX_SNF_RECORDS: usize = 2_048;
pub const MAX_ALARMS: usize = 256;

/// Validates ISA-95 Unified Namespace paths such as `factory/site_1/area/line_1/station_a/temp_c`.
pub fn valid_uns_path(path: &str) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.len() > 160 {
        return false;
    }
    let segments: Vec<&str> = trimmed.split('/').collect();
    if !(2..=8).contains(&segments.len()) {
        return false;
    }
    segments.iter().all(|seg| {
        !seg.is_empty()
            && *seg != "."
            && *seg != ".."
            && seg
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    })
}

pub fn tag_value_to_milli(val: &TagValue) -> Option<i64> {
    match val {
        TagValue::Bool(b) => Some(if *b { 1_000 } else { 0 }),
        TagValue::Int(i) => i.checked_mul(1_000),
        TagValue::Float(f) if f.is_finite() => {
            let scaled = (*f) * 1_000.0;
            if scaled >= (i64::MIN as f64) && scaled <= (i64::MAX as f64) {
                Some(scaled.round() as i64)
            } else {
                None
            }
        }
        _ => None,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsNodeBinding {
    pub uns_path: String,
    pub driver_id: String,
    pub tag: String,
    pub deadband_milli: i64,
    pub birth_status: String,
    pub birth_timestamp_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_value_milli: Option<i64>,
    pub suppressed_rbe_count: u64,
    pub published_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorianSample {
    pub seq: u64,
    pub uns_path: String,
    pub driver_id: String,
    pub tag: String,
    pub value_milli: i64,
    pub quality: String,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnfOutboxRecord {
    pub seq: u64,
    pub topic: String,
    pub payload: Value,
    pub captured_at_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlarmPriority {
    Critical,
    High,
    Medium,
    Low,
}

impl AlarmPriority {
    pub fn parse(raw: &str) -> Result<Self, DriverError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "critical" => Ok(Self::Critical),
            "high" => Ok(Self::High),
            "medium" => Ok(Self::Medium),
            "low" => Ok(Self::Low),
            _ => Err(DriverError::invalid_parameter(
                "Invalid alarm priority (expected critical, high, medium, or low)",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlarmState {
    ActiveUnacked,
    ActiveAcked,
    ClearedUnacked,
    Shelved,
    ClearedAcked,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndustrialAlarm {
    pub id: String,
    pub source: String,
    pub title: String,
    pub priority: AlarmPriority,
    pub state: AlarmState,
    pub details: Value,
    pub raised_at_ms: u64,
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acked_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shelved_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shelved_until_ms: Option<u64>,
}

/// Manages ISA-95 UNS bindings, RBE Deadband Historian, Store-and-Forward buffer, and ISA-18.2 alarms.
#[derive(Debug, Default)]
pub struct TelemetryPlatform {
    bindings_by_path: BTreeMap<String, UnsNodeBinding>,
    driver_tag_index: BTreeMap<(String, String), String>,
    historian: VecDeque<HistorianSample>,
    next_historian_seq: u64,
    snf_outbox: VecDeque<SnfOutboxRecord>,
    next_snf_seq: u64,
    snf_acked_count: u64,
    snf_dropped_oldest_count: u64,
    alarms: BTreeMap<String, IndustrialAlarm>,
}

impl TelemetryPlatform {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_empty_state(&self) -> bool {
        self.bindings_by_path.is_empty() && self.alarms.is_empty() && self.historian.is_empty()
    }

    pub fn bind_uns_tag(&mut self, spec: &Value) -> Result<UnsNodeBinding, DriverError> {
        let obj = spec
            .as_object()
            .ok_or_else(|| DriverError::invalid_parameter("UNS binding must be a JSON object"))?;
        let uns_path = obj
            .get("unsPath")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|p| valid_uns_path(p))
            .ok_or_else(|| {
                DriverError::invalid_parameter(
                    "Invalid unsPath (expected ISA-95 path like factory/site/line/station/tag)",
                )
            })?;
        if !self.bindings_by_path.contains_key(uns_path)
            && self.bindings_by_path.len() >= MAX_UNS_BINDINGS
        {
            return Err(DriverError::invalid_parameter(format!(
                "UNS binding limit reached ({MAX_UNS_BINDINGS})"
            )));
        }

        let driver_id = obj
            .get("driverId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 80)
            .ok_or_else(|| DriverError::invalid_parameter("Missing or invalid driverId"))?;
        let tag = obj
            .get("tag")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 80)
            .ok_or_else(|| DriverError::invalid_parameter("Missing or invalid tag"))?;

        let deadband_milli = match obj.get("deadbandMilli") {
            None | Some(Value::Null) => 0_i64,
            Some(v) => {
                let d = v.as_i64().ok_or_else(|| {
                    DriverError::invalid_parameter("deadbandMilli must be an integer >= 0")
                })?;
                if !(0..=1_000_000_000).contains(&d) {
                    return Err(DriverError::invalid_parameter(
                        "deadbandMilli must be within 0..=1_000_000_000",
                    ));
                }
                d
            }
        };

        if let Some(prev) = self.bindings_by_path.get(uns_path) {
            self.driver_tag_index
                .remove(&(prev.driver_id.clone(), prev.tag.clone()));
        }
        if let Some(prev_path) = self
            .driver_tag_index
            .remove(&(driver_id.to_string(), tag.to_string()))
            && prev_path != uns_path
        {
            self.bindings_by_path.remove(&prev_path);
        }
        let binding = UnsNodeBinding {
            uns_path: uns_path.to_string(),
            driver_id: driver_id.to_string(),
            tag: tag.to_string(),
            deadband_milli,
            birth_status: "DBIRTH".to_string(),
            birth_timestamp_ms: now_ms(),
            last_value_milli: None,
            suppressed_rbe_count: 0,
            published_count: 0,
        };
        self.driver_tag_index.insert(
            (binding.driver_id.clone(), binding.tag.clone()),
            binding.uns_path.clone(),
        );
        self.bindings_by_path
            .insert(binding.uns_path.clone(), binding.clone());
        Ok(binding)
    }

    pub fn list_uns_bindings(&self) -> Vec<UnsNodeBinding> {
        self.bindings_by_path.values().cloned().collect()
    }

    pub fn record_driver_tag_if_bound(
        &mut self,
        driver_id: &str,
        tag: &str,
        val_milli: i64,
        enqueue_snf: bool,
    ) -> Option<(bool, Option<HistorianSample>)> {
        let uns_path = self
            .driver_tag_index
            .get(&(driver_id.to_string(), tag.to_string()))?
            .clone();
        Some(self.record_uns_sample_internal(
            &uns_path,
            driver_id,
            tag,
            val_milli,
            "good",
            enqueue_snf,
        ))
    }

    pub fn record_explicit_sample(&mut self, spec: &Value) -> Result<Value, DriverError> {
        let obj = spec
            .as_object()
            .ok_or_else(|| DriverError::invalid_parameter("Historian sample must be an object"))?;
        let uns_path = obj
            .get("unsPath")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|p| valid_uns_path(p))
            .ok_or_else(|| DriverError::invalid_parameter("Invalid unsPath"))?;
        let value_milli = obj
            .get("valueMilli")
            .and_then(Value::as_i64)
            .ok_or_else(|| DriverError::invalid_parameter("valueMilli must be an integer"))?;
        let quality = obj
            .get("quality")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|q| matches!(*q, "good" | "uncertain" | "bad"))
            .unwrap_or("good");

        let explicit_driver = if let Some(raw_driver) = obj.get("driverId").and_then(Value::as_str)
        {
            let trimmed = raw_driver.trim();
            if trimmed.is_empty() || trimmed.len() > 80 {
                return Err(DriverError::invalid_parameter(
                    "driverId must be 1..=80 characters",
                ));
            }
            Some(trimmed.to_string())
        } else {
            None
        };
        let (driver_id, tag) = if let Some(b) = self.bindings_by_path.get(uns_path) {
            (b.driver_id.clone(), b.tag.clone())
        } else {
            (
                explicit_driver.unwrap_or_else(|| "manual".to_string()),
                uns_path.rsplit('/').next().unwrap_or("tag").to_string(),
            )
        };

        let (published, sample) =
            self.record_uns_sample_internal(uns_path, &driver_id, &tag, value_milli, quality, true);
        Ok(json!({
            "published": published,
            "suppressedByDeadband": !published,
            "sample": sample,
        }))
    }

    fn record_uns_sample_internal(
        &mut self,
        uns_path: &str,
        driver_id: &str,
        tag: &str,
        value_milli: i64,
        quality: &str,
        enqueue_snf: bool,
    ) -> (bool, Option<HistorianSample>) {
        if let Some(binding) = self.bindings_by_path.get_mut(uns_path)
            && let Some(prev) = binding.last_value_milli
            && binding.deadband_milli > 0
            && (i128::from(value_milli) - i128::from(prev)).abs()
                < i128::from(binding.deadband_milli)
        {
            binding.suppressed_rbe_count = binding.suppressed_rbe_count.saturating_add(1);
            return (false, None);
        }

        let ts = now_ms();
        self.next_historian_seq = self.next_historian_seq.saturating_add(1);
        let sample = HistorianSample {
            seq: self.next_historian_seq,
            uns_path: uns_path.to_string(),
            driver_id: driver_id.to_string(),
            tag: tag.to_string(),
            value_milli,
            quality: quality.to_string(),
            timestamp_ms: ts,
        };
        if let Some(binding) = self.bindings_by_path.get_mut(uns_path) {
            binding.last_value_milli = Some(value_milli);
            binding.published_count = binding.published_count.saturating_add(1);
        }
        while self.historian.len() >= MAX_HISTORIAN_SAMPLES {
            self.historian.pop_front();
        }
        self.historian.push_back(sample.clone());

        if enqueue_snf {
            self.enqueue_snf_record(
                format!("spBv1.0/{uns_path}"),
                json!({
                    "unsPath": uns_path,
                    "driverId": driver_id,
                    "tag": tag,
                    "valueMilli": value_milli,
                    "quality": quality,
                    "timestampMs": ts,
                }),
                ts,
            );
        }

        (true, Some(sample))
    }

    pub fn query_historian(&self, uns_path: Option<&str>, since_seq: u64, limit: usize) -> Value {
        let capped = limit.clamp(1, 500);
        let samples: Vec<HistorianSample> = self
            .historian
            .iter()
            .filter(|s| s.seq > since_seq && uns_path.is_none_or(|p| s.uns_path == p))
            .take(capped)
            .cloned()
            .collect();
        json!({
            "latestSeq": self.next_historian_seq,
            "count": samples.len(),
            "samples": samples,
        })
    }

    pub fn enqueue_snf_record(&mut self, topic: String, payload: Value, captured_at_ms: u64) {
        self.next_snf_seq = self.next_snf_seq.saturating_add(1);
        while self.snf_outbox.len() >= MAX_SNF_RECORDS {
            self.snf_outbox.pop_front();
            self.snf_dropped_oldest_count = self.snf_dropped_oldest_count.saturating_add(1);
        }
        self.snf_outbox.push_back(SnfOutboxRecord {
            seq: self.next_snf_seq,
            topic,
            payload,
            captured_at_ms,
        });
    }

    pub fn peek_snf(&self, limit: usize) -> Value {
        let capped = limit.clamp(1, 200);
        let records: Vec<SnfOutboxRecord> = self.snf_outbox.iter().take(capped).cloned().collect();
        json!({
            "bufferedCount": self.snf_outbox.len(),
            "ackedCount": self.snf_acked_count,
            "droppedOldestCount": self.snf_dropped_oldest_count,
            "oldestSeq": self.snf_outbox.front().map(|r| r.seq),
            "newestSeq": self.snf_outbox.back().map(|r| r.seq),
            "records": records,
        })
    }

    pub fn ack_snf(&mut self, up_to_seq: u64) -> Value {
        let mut acked = 0_u64;
        while let Some(front) = self.snf_outbox.front() {
            if front.seq <= up_to_seq {
                self.snf_outbox.pop_front();
                acked = acked.saturating_add(1);
            } else {
                break;
            }
        }
        self.snf_acked_count = self.snf_acked_count.saturating_add(acked);
        json!({
            "acked": acked,
            "remainingCount": self.snf_outbox.len(),
            "totalAckedCount": self.snf_acked_count,
        })
    }

    pub fn raise_alarm(&mut self, spec: &Value) -> Result<IndustrialAlarm, DriverError> {
        let obj = spec
            .as_object()
            .ok_or_else(|| DriverError::invalid_parameter("Alarm payload must be a JSON object"))?;
        let id = obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 80)
            .ok_or_else(|| DriverError::invalid_parameter("Missing alarm id"))?;
        if !self.alarms.contains_key(id) && self.alarms.len() >= MAX_ALARMS {
            // Evict oldest ClearedAcked entry before rejecting
            if let Some(evict_id) = self
                .alarms
                .iter()
                .filter(|(_, a)| a.state == AlarmState::ClearedAcked)
                .min_by_key(|(_, a)| a.updated_at_ms)
                .map(|(k, _)| k.clone())
            {
                self.alarms.remove(&evict_id);
            } else {
                return Err(DriverError::invalid_parameter(format!(
                    "Active alarm limit reached ({MAX_ALARMS})"
                )));
            }
        }
        let source = obj
            .get("source")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 80)
            .unwrap_or("aolinks-engine");
        let title = obj
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 160)
            .ok_or_else(|| DriverError::invalid_parameter("Missing alarm title"))?;
        let priority = match obj.get("priority").and_then(Value::as_str) {
            Some(p) => AlarmPriority::parse(p)?,
            None => AlarmPriority::High,
        };
        let details = obj.get("details").cloned().unwrap_or_else(|| json!({}));
        let ts = now_ms();

        let alarm = if let Some(existing) = self.alarms.get_mut(id) {
            if existing.state == AlarmState::Shelved {
                if existing.shelved_until_ms.is_some_and(|until| ts >= until) {
                    existing.state = AlarmState::ActiveUnacked;
                    existing.shelved_by = None;
                    existing.shelved_until_ms = None;
                    existing.acked_by = None;
                }
            } else {
                existing.state = AlarmState::ActiveUnacked;
                existing.acked_by = None;
            }
            existing.priority = priority;
            existing.title = title.to_string();
            existing.details = details;
            existing.updated_at_ms = ts;
            existing.clone()
        } else {
            let entry = IndustrialAlarm {
                id: id.to_string(),
                source: source.to_string(),
                title: title.to_string(),
                priority,
                state: AlarmState::ActiveUnacked,
                details,
                raised_at_ms: ts,
                updated_at_ms: ts,
                acked_by: None,
                shelved_by: None,
                shelved_until_ms: None,
            };
            self.alarms.insert(entry.id.clone(), entry.clone());
            entry
        };
        Ok(alarm)
    }

    pub fn acknowledge_alarm(
        &mut self,
        alarm_id: &str,
        actor: &str,
    ) -> Result<IndustrialAlarm, DriverError> {
        let alarm = self.alarms.get_mut(alarm_id.trim()).ok_or_else(|| {
            DriverError::new("tag_not_found", format!("Alarm '{alarm_id}' not found"))
        })?;
        let ts = now_ms();
        alarm.acked_by = Some(actor.to_string());
        alarm.updated_at_ms = ts;
        alarm.state = match alarm.state {
            AlarmState::ActiveUnacked => AlarmState::ActiveAcked,
            AlarmState::ClearedUnacked => AlarmState::ClearedAcked,
            other => other,
        };
        Ok(alarm.clone())
    }

    pub fn shelve_alarm(
        &mut self,
        alarm_id: &str,
        actor: &str,
        duration_sec: u64,
    ) -> Result<IndustrialAlarm, DriverError> {
        let alarm = self.alarms.get_mut(alarm_id.trim()).ok_or_else(|| {
            DriverError::new("tag_not_found", format!("Alarm '{alarm_id}' not found"))
        })?;
        if alarm.state == AlarmState::ClearedAcked {
            return Err(DriverError::invalid_parameter(
                "Cannot shelve an already cleared and acknowledged alarm",
            ));
        }
        let capped_sec = duration_sec.clamp(60, 86_400);
        let ts = now_ms();
        alarm.state = AlarmState::Shelved;
        alarm.shelved_by = Some(actor.to_string());
        alarm.shelved_until_ms = Some(ts.saturating_add(capped_sec.saturating_mul(1_000)));
        alarm.updated_at_ms = ts;
        Ok(alarm.clone())
    }

    pub fn clear_alarm(&mut self, alarm_id: &str) -> Result<IndustrialAlarm, DriverError> {
        let alarm = self.alarms.get_mut(alarm_id.trim()).ok_or_else(|| {
            DriverError::new("tag_not_found", format!("Alarm '{alarm_id}' not found"))
        })?;
        let ts = now_ms();
        alarm.updated_at_ms = ts;
        alarm.state = match alarm.state {
            AlarmState::ActiveUnacked => AlarmState::ClearedUnacked,
            AlarmState::ActiveAcked | AlarmState::Shelved => AlarmState::ClearedAcked,
            other => other,
        };
        Ok(alarm.clone())
    }

    pub fn list_alarms(&self) -> Value {
        let alarms: Vec<IndustrialAlarm> = self.alarms.values().cloned().collect();
        let unacked_count = alarms
            .iter()
            .filter(|a| {
                matches!(
                    a.state,
                    AlarmState::ActiveUnacked | AlarmState::ClearedUnacked
                )
            })
            .count();
        let active_count = alarms
            .iter()
            .filter(|a| matches!(a.state, AlarmState::ActiveUnacked | AlarmState::ActiveAcked))
            .count();
        let critical_count = alarms
            .iter()
            .filter(|a| {
                a.priority == AlarmPriority::Critical
                    && matches!(a.state, AlarmState::ActiveUnacked | AlarmState::ActiveAcked)
            })
            .count();
        let shelved_count = alarms
            .iter()
            .filter(|a| a.state == AlarmState::Shelved)
            .count();
        json!({
            "summary": {
                "total": alarms.len(),
                "activeCount": active_count,
                "unackedCount": unacked_count,
                "criticalActiveCount": critical_count,
                "shelvedCount": shelved_count,
            },
            "alarms": alarms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uns_rebind_evicts_stale_indices_and_alarms_handle_expiry_and_eviction() {
        let mut p = TelemetryPlatform::new();
        p.bind_uns_tag(&json!({
            "unsPath": "vinfast/hp/body/weld_1/current",
            "driverId": "plc-1",
            "tag": "weld_i",
            "deadbandMilli": 0
        }))
        .unwrap();
        // Re-bind same unsPath to new driver/tag -> old (plc-1, weld_i) must no longer record!
        p.bind_uns_tag(&json!({
            "unsPath": "vinfast/hp/body/weld_1/current",
            "driverId": "plc-2",
            "tag": "weld_i_v2",
            "deadbandMilli": 0
        }))
        .unwrap();
        assert!(
            p.record_driver_tag_if_bound("plc-1", "weld_i", 12_000, false)
                .is_none()
        );
        assert!(
            p.record_driver_tag_if_bound("plc-2", "weld_i_v2", 13_000, false)
                .is_some()
        );

        // Oversized driverId on explicit record must fail
        assert!(
            p.record_explicit_sample(&json!({
                "unsPath": "vinfast/hp/body/weld_1/manual",
                "driverId": "d".repeat(81),
                "valueMilli": 100
            }))
            .is_err()
        );

        // Expired shelve must un-shelve cleanly and clear acked_by on re-raise
        p.raise_alarm(&json!({ "id": "a1", "title": "Temp High", "priority": "high" }))
            .unwrap();
        p.acknowledge_alarm("a1", "op-1").unwrap();
        p.shelve_alarm("a1", "op-1", 120).unwrap();
        p.alarms.get_mut("a1").unwrap().shelved_until_ms = Some(1);
        let reraised = p
            .raise_alarm(&json!({ "id": "a1", "title": "Temp High Again", "priority": "critical" }))
            .unwrap();
        assert_eq!(reraised.state, AlarmState::ActiveUnacked);
        assert!(reraised.shelved_by.is_none());
        assert!(reraised.acked_by.is_none());

        // Shelving ClearedAcked must be rejected
        p.acknowledge_alarm("a1", "op-2").unwrap();
        p.clear_alarm("a1").unwrap();
        assert!(p.shelve_alarm("a1", "op-2", 120).is_err());

        // Oldest ClearedAcked (smallest updated_at_ms) is evicted when capacity reached
        p.alarms.get_mut("a1").unwrap().updated_at_ms = 10;
        for idx in 1..MAX_ALARMS {
            let id = format!("fill-{idx:03}");
            p.raise_alarm(&json!({ "id": id, "title": "Fill", "priority": "low" }))
                .unwrap();
            p.acknowledge_alarm(&format!("fill-{idx:03}"), "op")
                .unwrap();
            p.clear_alarm(&format!("fill-{idx:03}")).unwrap();
            p.alarms
                .get_mut(&format!("fill-{idx:03}"))
                .unwrap()
                .updated_at_ms = 100 + idx as u64;
        }
        assert_eq!(p.alarms.len(), MAX_ALARMS);
        p.raise_alarm(
            &json!({ "id": "new-alarm", "title": "Overflow Trigger", "priority": "high" }),
        )
        .unwrap();
        assert!(!p.alarms.contains_key("a1"));
        assert!(p.alarms.contains_key("new-alarm"));
    }
}
