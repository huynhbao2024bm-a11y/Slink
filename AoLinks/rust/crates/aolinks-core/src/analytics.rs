use crate::DispatchError;
use serde_json::{Value, json};

const MAX_SPC_SAMPLES: usize = 2_000;
const MIN_STATISTICAL_SAMPLES: usize = 5;
const MAX_ABS_SAMPLE_VALUE: i64 = 1_000_000_000;

fn safe_i64_bounded(val: &Value, field: &str) -> Result<i64, DispatchError> {
    let raw = val.as_i64().ok_or_else(|| {
        DispatchError::new("invalid_parameter", format!("{field} phải là số nguyên."))
    })?;
    if !(-MAX_ABS_SAMPLE_VALUE..=MAX_ABS_SAMPLE_VALUE).contains(&raw) {
        return Err(DispatchError::new(
            "invalid_parameter",
            format!("{field} vượt quá giới hạn an toàn ±{MAX_ABS_SAMPLE_VALUE}."),
        ));
    }
    Ok(raw)
}

/// Evaluates industrial Statistical Process Control (SPC / Six-Sigma Cp & Cpk)
/// and edge predictive drift/anomaly warnings using strictly deterministic integer fixed-point math.
pub fn evaluate_spc_and_predictive_drift(payload: &Value) -> Result<Value, DispatchError> {
    let obj = payload
        .as_object()
        .ok_or_else(|| DispatchError::new("invalid_message", "Payload SPC phải là JSON object."))?;

    let metric_name = obj
        .get("metricName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 80)
        .unwrap_or("process_metric");
    let unit = obj
        .get("unit")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 24)
        .unwrap_or("unit");

    let lsl = obj
        .get("lsl")
        .ok_or_else(|| DispatchError::new("invalid_parameter", "Thiếu giới hạn dưới (lsl)."))
        .and_then(|v| safe_i64_bounded(v, "lsl"))?;
    let usl = obj
        .get("usl")
        .ok_or_else(|| DispatchError::new("invalid_parameter", "Thiếu giới hạn trên (usl)."))
        .and_then(|v| safe_i64_bounded(v, "usl"))?;
    if lsl >= usl {
        return Err(DispatchError::new(
            "invalid_parameter",
            "Giới hạn kỹ thuật phải thỏa lsl < usl.",
        ));
    }
    let target = match obj.get("targetValue") {
        Some(v) => safe_i64_bounded(v, "targetValue")?,
        None => lsl.midpoint(usl),
    };
    if target < lsl || target > usl {
        return Err(DispatchError::new(
            "invalid_parameter",
            "Giá trị mục tiêu (targetValue) phải nằm trong [lsl..=usl].",
        ));
    }

    let raw_samples = obj
        .get("samples")
        .and_then(Value::as_array)
        .ok_or_else(|| DispatchError::new("invalid_parameter", "Thiếu danh sách samples."))?;
    if raw_samples.is_empty() || raw_samples.len() > MAX_SPC_SAMPLES {
        return Err(DispatchError::new(
            "invalid_parameter",
            format!("Số lượng samples phải nằm trong 1..={MAX_SPC_SAMPLES}."),
        ));
    }

    let mut samples = Vec::with_capacity(raw_samples.len());
    for (idx, item) in raw_samples.iter().enumerate() {
        let v = safe_i64_bounded(item, &format!("samples[{idx}]"))?;
        samples.push(v);
    }

    let ewma_alpha_bps: i128 = match obj.get("ewmaAlphaBps") {
        None | Some(Value::Null) => 2_500,
        Some(v) => {
            let alpha = v.as_u64().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    "ewmaAlphaBps phải là số nguyên 500..=5000.",
                )
            })?;
            if !(500..=5_000).contains(&alpha) {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    "ewmaAlphaBps phải nằm trong 500..=5000.",
                ));
            }
            i128::from(alpha)
        }
    };

    let z_thresh_milli: i128 = match obj.get("zThresholdMilli") {
        None | Some(Value::Null) => 3_000,
        Some(v) => {
            let z = v.as_i64().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    "zThresholdMilli phải là số nguyên 1000..=6000.",
                )
            })?;
            if !(1_000..=6_000).contains(&z) {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    "zThresholdMilli phải nằm trong 1000..=6000.",
                ));
            }
            i128::from(z)
        }
    };

    let scrap_cost_vnd: Option<i128> = match obj.get("scrapCostVndPerDefect") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let cost = v.as_i64().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    "scrapCostVndPerDefect phải là số nguyên >= 0.",
                )
            })?;
            if !(0..=1_000_000_000).contains(&cost) {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    "scrapCostVndPerDefect ngoài giới hạn 0..=1_000_000_000.",
                ));
            }
            Some(i128::from(cost))
        }
    };

    let n = samples.len() as i128;
    let sum: i128 = samples.iter().fold(0_i128, |acc, &x| acc + i128::from(x));
    let mean_milli: i128 = (sum * 1_000) / n;

    let min_val = *samples.iter().min().unwrap_or(&0);
    let max_val = *samples.iter().max().unwrap_or(&0);

    let mut out_of_spec_indices = Vec::new();
    for (idx, &x) in samples.iter().enumerate() {
        if x < lsl || x > usl {
            out_of_spec_indices.push(idx);
        }
    }
    let out_of_spec_count = out_of_spec_indices.len();
    let estimated_scrap_vnd =
        scrap_cost_vnd.map(|unit_cost| unit_cost * (out_of_spec_count as i128));

    // EWMA drift curve (milli scale)
    let mut ewma_milli: i128 = i128::from(samples[0]) * 1_000;
    for &x in samples.iter().skip(1) {
        let x_milli = i128::from(x) * 1_000;
        ewma_milli = (ewma_alpha_bps * x_milli + (10_000 - ewma_alpha_bps) * ewma_milli) / 10_000;
    }

    // Phase 3 fallback per ml-adoption-playbook when sample size < 5
    if samples.len() < MIN_STATISTICAL_SAMPLES {
        let health_status = if out_of_spec_count > 0 {
            "spec_violation"
        } else {
            "healthy"
        };
        return Ok(json!({
            "metricName": metric_name,
            "unit": unit,
            "sampleCount": samples.len(),
            "modelMode": "heuristic_fallback",
            "fallbackReason": "Cần tối thiểu 5 mẫu để tính phương sai SPC/Cpk tin cậy.",
            "lsl": lsl,
            "targetValue": target,
            "usl": usl,
            "min": min_val,
            "max": max_val,
            "meanMilli": mean_milli,
            "ewmaMilli": ewma_milli,
            "sigmaMilli": Value::Null,
            "uclMilli": Value::Null,
            "lclMilli": Value::Null,
            "cpMilli": Value::Null,
            "cpkMilli": Value::Null,
            "capabilityGrade": "insufficient_samples",
            "outOfSpecCount": out_of_spec_count,
            "outOfSpecIndices": out_of_spec_indices,
            "anomalyIndices": [],
            "slopeMilliPerSample": 0,
            "predictedStepsToSpecBreach": Value::Null,
            "healthStatus": health_status,
            "estimatedScrapVnd": estimated_scrap_vnd,
        }));
    }

    // Exact sample standard deviation in milli scale via u128::isqrt() (zero floats!)
    let mut sum_sq: u128 = 0;
    for &x in &samples {
        let diff = (i128::from(x) * 1_000) - mean_milli;
        let abs_diff = diff.unsigned_abs();
        sum_sq = sum_sq.saturating_add(abs_diff.saturating_mul(abs_diff));
    }
    let var_micro = sum_sq / ((samples.len() - 1) as u128);
    let sigma_milli = i128::try_from(var_micro.isqrt()).unwrap_or(i128::MAX);

    let ucl_milli = mean_milli + 3 * sigma_milli;
    let lcl_milli = mean_milli - 3 * sigma_milli;

    let (cp_milli, cpk_milli, capability_grade) = if sigma_milli == 0 {
        if out_of_spec_count == 0
            && mean_milli > i128::from(lsl) * 1_000
            && mean_milli < i128::from(usl) * 1_000
        {
            (99_990_i128, 99_990_i128, "six_sigma_zero_drift")
        } else {
            (99_990_i128, 0_i128, "incapable")
        }
    } else {
        let spec_span_milli = i128::from(usl - lsl) * 1_000;
        let cp = (spec_span_milli * 1_000) / (6 * sigma_milli);
        let cpu = ((i128::from(usl) * 1_000 - mean_milli) * 1_000) / (3 * sigma_milli);
        let cpl = ((mean_milli - i128::from(lsl) * 1_000) * 1_000) / (3 * sigma_milli);
        let cpk = cpu.min(cpl);
        let grade = if cpk >= 2_000 {
            "6σ"
        } else if cpk >= 1_670 {
            "5σ"
        } else if cpk >= 1_330 {
            "capable_4σ"
        } else if cpk >= 1_000 {
            "marginal_3σ"
        } else {
            "incapable"
        };
        (cp, cpk, grade)
    };

    // Z-score anomaly detector (milli units)
    let anomaly_limit_milli = (z_thresh_milli * sigma_milli) / 1_000;
    let mut anomaly_indices = Vec::new();
    if sigma_milli > 0 {
        for (idx, &x) in samples.iter().enumerate() {
            let dev = ((i128::from(x) * 1_000) - mean_milli).abs();
            if dev > anomaly_limit_milli {
                anomaly_indices.push(idx);
            }
        }
    }

    // Integer OLS trend estimator in milli units per sample
    // 2*i_bar = n - 1 -> use scaled (2*i - (n - 1)) to keep centering integer-exact!
    let mut num_slope: i128 = 0;
    let mut den_slope: i128 = 0;
    for (idx, &x) in samples.iter().enumerate() {
        let dx2 = 2 * (idx as i128) - (n - 1);
        let dy = (i128::from(x) * 1_000) - mean_milli;
        num_slope = num_slope.saturating_add(dx2.saturating_mul(dy));
        den_slope = den_slope.saturating_add(dx2.saturating_mul(dx2));
    }
    // Since dx2 = 2*(i - i_bar), sum(dx2*dy) / sum(dx2^2) is slope / 2 -> multiply num_slope by 2!
    let slope_milli_per_sample: i128 = if den_slope == 0 {
        0
    } else {
        (num_slope.saturating_mul(2)) / den_slope
    };

    let predicted_steps_to_breach: Option<u64> = if slope_milli_per_sample > 0 {
        let usl_milli = i128::from(usl) * 1_000;
        if ewma_milli >= usl_milli {
            Some(0)
        } else {
            let steps =
                (usl_milli - ewma_milli + slope_milli_per_sample - 1) / slope_milli_per_sample;
            u64::try_from(steps).ok().filter(|&s| s <= 10_000)
        }
    } else if slope_milli_per_sample < 0 {
        let lsl_milli = i128::from(lsl) * 1_000;
        if ewma_milli <= lsl_milli {
            Some(0)
        } else {
            let abs_slope = -slope_milli_per_sample;
            let steps = (ewma_milli - lsl_milli + abs_slope - 1) / abs_slope;
            u64::try_from(steps).ok().filter(|&s| s <= 10_000)
        }
    } else {
        None
    };

    let ewma_near_limit = sigma_milli > 0 && (ewma_milli - mean_milli).abs() >= 2 * sigma_milli;
    let health_status = if out_of_spec_count > 0 {
        "spec_violation"
    } else if !anomaly_indices.is_empty() || cpk_milli < 1_000 {
        "out_of_control"
    } else if ewma_near_limit || predicted_steps_to_breach.is_some_and(|s| s <= 25) {
        "drift_warning"
    } else {
        "healthy"
    };

    Ok(json!({
        "metricName": metric_name,
        "unit": unit,
        "sampleCount": samples.len(),
        "modelMode": "ewma_zscore_spc",
        "lsl": lsl,
        "targetValue": target,
        "usl": usl,
        "min": min_val,
        "max": max_val,
        "meanMilli": mean_milli,
        "ewmaMilli": ewma_milli,
        "sigmaMilli": sigma_milli,
        "uclMilli": ucl_milli,
        "lclMilli": lcl_milli,
        "cpMilli": cp_milli,
        "cpkMilli": cpk_milli,
        "capabilityGrade": capability_grade,
        "outOfSpecCount": out_of_spec_count,
        "outOfSpecIndices": out_of_spec_indices,
        "anomalyIndices": anomaly_indices,
        "slopeMilliPerSample": slope_milli_per_sample,
        "predictedStepsToSpecBreach": predicted_steps_to_breach,
        "healthStatus": health_status,
        "estimatedScrapVnd": estimated_scrap_vnd,
    }))
}

/// Evaluates industrial MTBF, MTTR, ACK latency, and top recurring alarm Pareto using
/// deterministic integer arithmetic (zero floats).
pub fn evaluate_reliability_kpis(payload: &Value) -> Result<Value, DispatchError> {
    let obj = payload.as_object().ok_or_else(|| {
        DispatchError::new(
            "invalid_message",
            "Payload reliability phải là JSON object.",
        )
    })?;
    let alarms = obj
        .get("alarms")
        .and_then(Value::as_array)
        .ok_or_else(|| DispatchError::new("invalid_parameter", "Thiếu danh sách alarms."))?;
    if alarms.len() > 2_000 {
        return Err(DispatchError::new(
            "invalid_parameter",
            "Số lượng alarms vượt giới hạn 2000.",
        ));
    }

    let window_ms: u64 = match obj.get("windowMs") {
        None | Some(Value::Null) => 86_400_000,
        Some(v) => v.as_u64().filter(|&w| w > 0).ok_or_else(|| {
            DispatchError::new("invalid_parameter", "windowMs phải là số nguyên > 0.")
        })?,
    };
    let downtime_rate_vnd: Option<i128> = match obj.get("downtimeCostVndPerMinute") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let rate = v
                .as_i64()
                .filter(|&r| (0..=1_000_000_000).contains(&r))
                .ok_or_else(|| {
                    DispatchError::new(
                        "invalid_parameter",
                        "downtimeCostVndPerMinute phải trong 0..=1_000_000_000.",
                    )
                })?;
            Some(i128::from(rate))
        }
    };
    let safety_interlock_active = obj
        .get("safetyInterlockActive")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let mut total_alarms: u64 = 0;
    let mut active_alarms: u64 = 0;
    let mut unacked_alarms: u64 = 0;
    let mut critical_active_alarms: u64 = 0;
    let mut shelved_alarms: u64 = 0;
    let mut failure_events: u64 = 0;
    let mut resolved_durations: u128 = 0;
    let mut resolved_count: u128 = 0;
    let mut ack_durations: u128 = 0;
    let mut ack_count: u128 = 0;
    let mut total_downtime_ms: u128 = 0;
    let mut by_source: std::collections::BTreeMap<String, (u64, u64)> =
        std::collections::BTreeMap::new();

    for item in alarms {
        let Some(alarm) = item.as_object() else {
            return Err(DispatchError::new(
                "invalid_parameter",
                "Mỗi phần tử alarm phải là JSON object.",
            ));
        };
        total_alarms += 1;
        let state = alarm.get("state").and_then(Value::as_str).unwrap_or("");
        let priority = alarm.get("priority").and_then(Value::as_str).unwrap_or("");
        let source = alarm
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let raised_at = alarm.get("raisedAtMs").and_then(Value::as_u64).unwrap_or(0);
        let updated_at = alarm
            .get("updatedAtMs")
            .and_then(Value::as_u64)
            .unwrap_or(raised_at);
        let duration_ms = updated_at.saturating_sub(raised_at);

        let is_active = matches!(state, "active_unacked" | "active_acked");
        let is_cleared = matches!(state, "cleared_unacked" | "cleared_acked");
        if is_active {
            active_alarms += 1;
            if priority == "critical" {
                critical_active_alarms += 1;
            }
        }
        if matches!(state, "active_unacked" | "cleared_unacked") {
            unacked_alarms += 1;
        }
        if state == "shelved" {
            shelved_alarms += 1;
        }
        if matches!(priority, "critical" | "high") {
            failure_events += 1;
            total_downtime_ms = total_downtime_ms.saturating_add(u128::from(duration_ms));
        }
        if alarm.get("ackedBy").and_then(Value::as_str).is_some() {
            ack_durations = ack_durations.saturating_add(u128::from(duration_ms));
            ack_count += 1;
        }
        if is_cleared {
            resolved_durations = resolved_durations.saturating_add(u128::from(duration_ms));
            resolved_count += 1;
        }

        let entry = by_source.entry(source.to_string()).or_insert((0, 0));
        entry.0 += 1;
        if priority == "critical" {
            entry.1 += 1;
        }
    }

    let mttr_ms: Option<u64> = resolved_durations
        .checked_div(resolved_count)
        .and_then(|v| u64::try_from(v).ok());
    let mean_ack_ms: Option<u64> = ack_durations
        .checked_div(ack_count)
        .and_then(|v| u64::try_from(v).ok());
    let mtbf_ms: u64 = window_ms.checked_div(failure_events).unwrap_or(window_ms);

    let mut pareto: Vec<(String, u64, u64)> = by_source
        .into_iter()
        .map(|(src, (count, crit))| (src, count, crit))
        .collect();
    pareto.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let pareto_json: Vec<Value> = pareto
        .into_iter()
        .take(5)
        .map(|(source, alarm_count, critical_count)| {
            json!({
                "source": source,
                "alarmCount": alarm_count,
                "criticalCount": critical_count,
            })
        })
        .collect();

    let estimated_downtime_vnd = downtime_rate_vnd.map(|rate_per_min| {
        let mins = i128::try_from(total_downtime_ms / 60_000).unwrap_or(0);
        mins.saturating_mul(rate_per_min)
    });
    let health_grade = if safety_interlock_active || critical_active_alarms > 0 {
        "critical_interlock"
    } else if unacked_alarms > 0 || active_alarms > 0 {
        "attention_required"
    } else {
        "nominal"
    };

    Ok(json!({
        "windowMs": window_ms,
        "totalAlarms": total_alarms,
        "activeAlarms": active_alarms,
        "unackedAlarms": unacked_alarms,
        "criticalActiveAlarms": critical_active_alarms,
        "shelvedAlarms": shelved_alarms,
        "failureEvents": failure_events,
        "mtbfMs": mtbf_ms,
        "mttrMs": mttr_ms,
        "meanAckMs": mean_ack_ms,
        "totalFailureDowntimeMs": u64::try_from(total_downtime_ms).unwrap_or(u64::MAX),
        "estimatedDowntimeVnd": estimated_downtime_vnd,
        "paretoBySource": pareto_json,
        "healthGrade": health_grade,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spc_fallback_mode_for_small_sample_batch() {
        let out = evaluate_spc_and_predictive_drift(&json!({
            "metricName": "bolt_torque",
            "unit": "dNm",
            "lsl": 900,
            "targetValue": 1000,
            "usl": 1100,
            "samples": [1000, 1005, 1120],
            "scrapCostVndPerDefect": 150000
        }))
        .unwrap();

        assert_eq!(out["modelMode"], "heuristic_fallback");
        assert!(out["cpkMilli"].is_null());
        assert_eq!(out["outOfSpecCount"], 1);
        assert_eq!(out["healthStatus"], "spec_violation");
        assert_eq!(out["estimatedScrapVnd"], 150000);
    }

    #[test]
    fn spc_zero_drift_yields_six_sigma_grade() {
        let out = evaluate_spc_and_predictive_drift(&json!({
            "lsl": 950,
            "targetValue": 1000,
            "usl": 1050,
            "samples": [1000, 1000, 1000, 1000, 1000, 1000]
        }))
        .unwrap();
        assert_eq!(out["modelMode"], "ewma_zscore_spc");
        assert_eq!(out["sigmaMilli"], 0);
        assert_eq!(out["cpkMilli"], 99_990);
        assert_eq!(out["capabilityGrade"], "six_sigma_zero_drift");
        assert_eq!(out["healthStatus"], "healthy");
    }

    #[test]
    fn spc_detects_capable_process_drift_and_zscore_anomaly() {
        let capable = evaluate_spc_and_predictive_drift(&json!({
            "metricName": "weld_current_ma",
            "lsl": 9000,
            "targetValue": 10000,
            "usl": 11000,
            "samples": [9990, 10010, 10000, 10005, 9995, 10000, 10002, 9998]
        }))
        .unwrap();
        assert_eq!(capable["healthStatus"], "healthy");
        assert!(capable["cpkMilli"].as_i64().unwrap() >= 2000);

        let drifting = evaluate_spc_and_predictive_drift(&json!({
            "lsl": 100,
            "targetValue": 150,
            "usl": 200,
            "samples": [150, 154, 158, 162, 166, 170, 174, 178]
        }))
        .unwrap();
        assert!(drifting["slopeMilliPerSample"].as_i64().unwrap() > 0);
        assert!(drifting["predictedStepsToSpecBreach"].as_u64().unwrap() <= 25);
        assert!(matches!(
            drifting["healthStatus"].as_str(),
            Some("drift_warning" | "out_of_control")
        ));

        let outlier = evaluate_spc_and_predictive_drift(&json!({
            "lsl": 0,
            "targetValue": 500,
            "usl": 1000,
            "samples": [500, 501, 499, 500, 500, 501, 499, 500, 500, 501, 499, 500, 500, 950]
        }))
        .unwrap();
        assert_eq!(outlier["anomalyIndices"], json!([13]));
        assert_eq!(outlier["healthStatus"], "out_of_control");

        let on_usl_boundary = evaluate_spc_and_predictive_drift(&json!({
            "lsl": 950,
            "targetValue": 1000,
            "usl": 1050,
            "samples": [1050, 1050, 1050, 1050, 1050]
        }))
        .unwrap();
        assert_eq!(on_usl_boundary["sigmaMilli"], 0);
        assert_eq!(on_usl_boundary["cpkMilli"], 0);
        assert_eq!(on_usl_boundary["capabilityGrade"], "incapable");
    }

    #[test]
    fn reliability_kpis_computes_mtbf_mttr_pareto_and_downtime_cost() {
        let out = evaluate_reliability_kpis(&json!({
            "windowMs": 3_600_000,
            "downtimeCostVndPerMinute": 50_000,
            "safetyInterlockActive": false,
            "alarms": [
                {
                    "id": "a1", "source": "plc-press-01", "priority": "critical",
                    "state": "cleared_acked", "raisedAtMs": 1_000, "updatedAtMs": 121_000, "ackedBy": "op1"
                },
                {
                    "id": "a2", "source": "plc-press-01", "priority": "high",
                    "state": "active_unacked", "raisedAtMs": 200_000, "updatedAtMs": 260_000
                },
                {
                    "id": "a3", "source": "scale-02", "priority": "low",
                    "state": "cleared_acked", "raisedAtMs": 300_000, "updatedAtMs": 310_000, "ackedBy": "op2"
                }
            ]
        }))
        .unwrap();

        assert_eq!(out["totalAlarms"], 3);
        assert_eq!(out["activeAlarms"], 1);
        assert_eq!(out["unackedAlarms"], 1);
        assert_eq!(out["failureEvents"], 2);
        assert_eq!(out["mtbfMs"], 1_800_000);
        assert_eq!(out["mttrMs"], 65_000);
        assert_eq!(out["meanAckMs"], 65_000);
        assert_eq!(out["totalFailureDowntimeMs"], 180_000);
        assert_eq!(out["estimatedDowntimeVnd"], 150_000);
        assert_eq!(out["paretoBySource"][0]["source"], "plc-press-01");
        assert_eq!(out["paretoBySource"][0]["alarmCount"], 2);
        assert_eq!(out["healthGrade"], "attention_required");
    }
}
