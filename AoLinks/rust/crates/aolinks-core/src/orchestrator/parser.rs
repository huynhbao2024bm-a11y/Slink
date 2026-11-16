use super::automotive::shop_name_for;
use super::{MAX_STATIONS, StationSpec};
use crate::DispatchError;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const MAX_BATCH_RUNS: u64 = 1000;
const MAX_DISTURBANCE_LEVEL: u64 = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ControlMode {
    ZeroDrift,
    ToleranceControlled,
}

impl ControlMode {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::ZeroDrift => "zero_drift",
            Self::ToleranceControlled => "tolerance_controlled",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum FaultType {
    Estop,
    ToleranceBreach,
    DagCycle,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct FaultInjection {
    pub(super) fault_type: FaultType,
    pub(super) station_id: String,
    pub(super) run_index: u64,
}

fn optional_trimmed_string(
    obj: &Map<String, Value>,
    key: &str,
    max_len: usize,
    require_identifier: bool,
    field_label: &str,
) -> Result<Option<String>, DispatchError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let s = v.as_str().map(str::trim).ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    format!("Trường '{field_label}' phải là chuỗi hợp lệ."),
                )
            })?;
            let valid = if require_identifier {
                crate::identifier(s, max_len)
            } else {
                !s.is_empty() && s.len() <= max_len
            };
            if !valid {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    format!("Giá trị '{field_label}' không hợp lệ."),
                ));
            }
            Ok(Some(s.to_owned()))
        }
    }
}

pub(super) fn parse_run_params(
    payload: &Value,
    known_stations: &BTreeSet<String>,
    default_abort_station: &str,
) -> Result<(u64, ControlMode, u64, u64, Option<FaultInjection>), DispatchError> {
    let obj = payload.as_object().ok_or_else(|| {
        DispatchError::new(
            "invalid_parameter",
            "Dữ liệu đầu vào điều phối phải là một đối tượng JSON.",
        )
    })?;

    let runs = match obj.get("runs") {
        None | Some(Value::Null) => 10_u64,
        Some(v) => {
            let n = v.as_u64().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    "Số lượng xe 'runs' phải là số nguyên từ 1 đến 1000.",
                )
            })?;
            if !(1..=MAX_BATCH_RUNS).contains(&n) {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    "Số lượng xe 'runs' phải nằm trong khoảng 1..=1000.",
                ));
            }
            n
        }
    };

    let mode = match obj.get("mode") {
        None | Some(Value::Null) => ControlMode::ZeroDrift,
        Some(v) => match v.as_str() {
            Some("zero_drift") => ControlMode::ZeroDrift,
            Some("tolerance_controlled") => ControlMode::ToleranceControlled,
            _ => {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    "Chế độ điều khiển 'mode' chỉ hỗ trợ 'zero_drift' hoặc 'tolerance_controlled'.",
                ));
            }
        },
    };

    let seed = match obj.get("seed") {
        None | Some(Value::Null) => 42_u64,
        Some(v) => v.as_u64().ok_or_else(|| {
            DispatchError::new(
                "invalid_parameter",
                "Hạt giống 'seed' phải là số nguyên không âm.",
            )
        })?,
    };

    let disturbance_level = match obj.get("disturbanceLevel") {
        None | Some(Value::Null) => match mode {
            ControlMode::ZeroDrift => 0_u64,
            ControlMode::ToleranceControlled => 25_u64,
        },
        Some(v) => {
            let d = v.as_u64().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    "Mức nhiễu 'disturbanceLevel' phải là số nguyên từ 0 đến 100.",
                )
            })?;
            if d > MAX_DISTURBANCE_LEVEL {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    "Mức nhiễu 'disturbanceLevel' phải nằm trong khoảng 0..=100.",
                ));
            }
            d
        }
    };

    let fault_injection = parse_fault_injection(obj, known_stations, default_abort_station, runs)?;
    Ok((runs, mode, seed, disturbance_level, fault_injection))
}

fn parse_fault_injection(
    obj: &Map<String, Value>,
    known_stations: &BTreeSet<String>,
    default_abort_station: &str,
    runs: u64,
) -> Result<Option<FaultInjection>, DispatchError> {
    let Some(val) = obj.get("faultInjection") else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let fi_obj = val.as_object().ok_or_else(|| {
        DispatchError::new(
            "invalid_parameter",
            "'faultInjection' phải là đối tượng JSON hoặc null.",
        )
    })?;
    let fault_type = match fi_obj.get("type").and_then(Value::as_str) {
        Some("estop") => FaultType::Estop,
        Some("tolerance_breach") => FaultType::ToleranceBreach,
        Some("dag_cycle") => FaultType::DagCycle,
        Some(_) => {
            return Err(DispatchError::new(
                "invalid_parameter",
                "Loại lỗi 'faultInjection.type' chỉ hỗ trợ 'estop', 'tolerance_breach' hoặc 'dag_cycle'.",
            ));
        }
        None => {
            return Err(DispatchError::new(
                "invalid_parameter",
                "Thiếu loại lỗi 'faultInjection.type'.",
            ));
        }
    };

    let default_station = match fault_type {
        FaultType::Estop if known_stations.contains("ST-13") => "ST-13",
        FaultType::ToleranceBreach if known_stations.contains("ST-04") => "ST-04",
        _ => default_abort_station,
    };
    let station_id = match fi_obj.get("stationId") {
        None | Some(Value::Null) => default_station.to_owned(),
        Some(st_val) => {
            let s = st_val.as_str().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    "'faultInjection.stationId' phải là chuỗi mã trạm.",
                )
            })?;
            if fault_type != FaultType::DagCycle && !known_stations.contains(s) {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    format!("Mã trạm diễn tập lỗi không tồn tại: {s}"),
                ));
            }
            s.to_owned()
        }
    };

    let run_index = match fi_obj.get("runIndex") {
        None | Some(Value::Null) => 0_u64,
        Some(idx_val) => {
            let idx = idx_val.as_u64().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    "'faultInjection.runIndex' phải là số nguyên không âm.",
                )
            })?;
            if idx >= runs {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    format!(
                        "'faultInjection.runIndex' ({idx}) phải nhỏ hơn tổng số xe 'runs' ({runs})."
                    ),
                ));
            }
            idx
        }
    };

    Ok(Some(FaultInjection {
        fault_type,
        station_id,
        run_index,
    }))
}

pub(super) fn parse_custom_pipeline_specs(
    payload: &Value,
) -> Result<(String, String, Vec<StationSpec>), DispatchError> {
    let obj = payload.as_object().ok_or_else(|| {
        DispatchError::new(
            "invalid_parameter",
            "Dữ liệu đầu vào điều phối DAG phải là một đối tượng JSON.",
        )
    })?;

    let pipeline_id = obj
        .get("pipelineId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| crate::identifier(s, 80))
        .ok_or_else(|| {
            DispatchError::new(
                "invalid_parameter",
                "Mã quy trình 'pipelineId' không hợp lệ.",
            )
        })?
        .to_owned();

    let name_vi = optional_trimmed_string(obj, "nameVi", 120, false, "nameVi")?
        .unwrap_or_else(|| pipeline_id.clone());

    let raw_stations = obj
        .get("stations")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            DispatchError::new(
                "invalid_parameter",
                "Thiếu danh sách trạm 'stations' trong cấu hình DAG.",
            )
        })?;

    if raw_stations.is_empty() || raw_stations.len() > MAX_STATIONS {
        return Err(DispatchError::new(
            "invalid_parameter",
            "Danh sách trạm DAG phải có từ 1 đến 128 trạm.",
        ));
    }

    let mut specs = Vec::with_capacity(raw_stations.len());
    for (idx, item) in raw_stations.iter().enumerate() {
        specs.push(parse_single_station(idx, item)?);
    }

    Ok((pipeline_id, name_vi, specs))
}

fn parse_single_station(idx: usize, item: &Value) -> Result<StationSpec, DispatchError> {
    let st = item.as_object().ok_or_else(|| {
        DispatchError::new(
            "invalid_parameter",
            format!("Trạm thứ {} phải là đối tượng JSON.", idx + 1),
        )
    })?;
    let station_id = st
        .get("stationId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| crate::identifier(s, 40))
        .ok_or_else(|| {
            DispatchError::new(
                "invalid_parameter",
                format!("Mã trạm thứ {} không hợp lệ.", idx + 1),
            )
        })?
        .to_owned();
    let shop_id = optional_trimmed_string(st, "shopId", 40, true, "shopId")?
        .unwrap_or_else(|| "SHOP-CUSTOM".to_owned());
    let shop_name = optional_trimmed_string(st, "shopName", 80, false, "shopName")?
        .unwrap_or_else(|| shop_name_for(&shop_id).to_owned());
    let name_vi = optional_trimmed_string(st, "nameVi", 120, false, "nameVi")?
        .unwrap_or_else(|| station_id.clone());
    let metric_name = optional_trimmed_string(st, "metricName", 60, true, "metricName")?
        .unwrap_or_else(|| "process_metric".to_owned());
    let unit = optional_trimmed_string(st, "unit", 24, false, "unit")?
        .unwrap_or_else(|| "unit".to_owned());

    let target_value = st
        .get("targetValue")
        .and_then(Value::as_i64)
        .ok_or_else(|| {
            DispatchError::new(
                "invalid_parameter",
                format!("Trạm {station_id} thiếu số nguyên targetValue."),
            )
        })?;
    let min_acceptable = st
        .get("minAcceptable")
        .and_then(Value::as_i64)
        .ok_or_else(|| {
            DispatchError::new(
                "invalid_parameter",
                format!("Trạm {station_id} thiếu số nguyên minAcceptable."),
            )
        })?;
    let max_acceptable = st
        .get("maxAcceptable")
        .and_then(Value::as_i64)
        .ok_or_else(|| {
            DispatchError::new(
                "invalid_parameter",
                format!("Trạm {station_id} thiếu số nguyên maxAcceptable."),
            )
        })?;
    let cycle_time_ms = match st.get("cycleTimeMs") {
        None | Some(Value::Null) => 1000_u64,
        Some(v) => {
            let ms = v.as_u64().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    format!("Trạm {station_id} có cycleTimeMs không hợp lệ."),
                )
            })?;
            if !(1..=3_600_000).contains(&ms) {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    format!("Trạm {station_id} có cycleTimeMs phải nằm trong 1..=3600000."),
                ));
            }
            ms
        }
    };

    let depends_on = match st.get("dependsOn") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(arr)) => {
            if arr.len() > MAX_STATIONS {
                return Err(DispatchError::new(
                    "invalid_parameter",
                    format!("Trạm {station_id} vượt giới hạn tối đa {MAX_STATIONS} dependsOn."),
                ));
            }
            let mut deps = Vec::with_capacity(arr.len());
            for dep in arr {
                let dep_str = dep
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 40)
                    .ok_or_else(|| {
                        DispatchError::new(
                            "invalid_parameter",
                            format!("Trạm {station_id} có dependsOn không hợp lệ."),
                        )
                    })?;
                deps.push(dep_str.to_owned());
            }
            deps
        }
        Some(_) => {
            return Err(DispatchError::new(
                "invalid_parameter",
                format!("Trạm {station_id} có dependsOn không phải mảng."),
            ));
        }
    };

    Ok(StationSpec {
        station_id,
        shop_id,
        shop_name,
        name_vi,
        metric_name,
        unit,
        target_value,
        min_acceptable,
        max_acceptable,
        depends_on,
        cycle_time_ms,
        secondary_metrics: BTreeMap::new(),
    })
}
