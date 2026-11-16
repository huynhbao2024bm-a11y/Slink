pub mod automotive;
pub mod parser;
#[cfg(test)]
mod tests;

use crate::DispatchError;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub use automotive::{
    AUTOMOTIVE_PIPELINE_ID, AUTOMOTIVE_PIPELINE_NAME_VI, automotive_blueprint_value,
    automotive_factory_v1, cached_automotive_schedule, shop_name_for,
};
use parser::{
    ControlMode, FaultInjection, FaultType, parse_custom_pipeline_specs, parse_run_params,
};

const MAX_STATIONS: usize = 128;
const PI_SCALE: i128 = 1000;
const PI_KP_NUM: i128 = 150;
const PI_KI_NUM: i128 = 700;
const MAX_PI_STEPS: u32 = 64;

/// OMAC PackML finite-state machine states.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PackMlState {
    Idle,
    Starting,
    Execute,
    Completing,
    Complete,
    Holding,
    Held,
    UnHolding,
    Aborting,
    Aborted,
}

/// Recorded PackML state transition with deterministic virtual simulation timestamp.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackMlTransition {
    pub from: PackMlState,
    pub to: PackMlState,
    pub sim_time_ms: u64,
    pub reason: String,
}

/// Deterministic PackML state machine tracking transition history.
#[derive(Debug, Clone)]
pub struct PackMlMachine {
    state: PackMlState,
    transitions: Vec<PackMlTransition>,
}

impl Default for PackMlMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl PackMlMachine {
    pub fn new() -> Self {
        Self {
            state: PackMlState::Idle,
            transitions: Vec::new(),
        }
    }

    pub fn state(&self) -> PackMlState {
        self.state
    }

    pub fn transitions(&self) -> &[PackMlTransition] {
        &self.transitions
    }

    pub fn transition(
        &mut self,
        to: PackMlState,
        sim_time_ms: u64,
        reason: impl Into<String>,
    ) -> Result<(), DispatchError> {
        let allowed = matches!(
            (self.state, to),
            (PackMlState::Idle, PackMlState::Starting)
                | (
                    PackMlState::Starting,
                    PackMlState::Execute | PackMlState::Aborting
                )
                | (
                    PackMlState::Execute,
                    PackMlState::Completing | PackMlState::Holding | PackMlState::Aborting
                )
                | (
                    PackMlState::Holding,
                    PackMlState::Held | PackMlState::Aborting
                )
                | (
                    PackMlState::Held,
                    PackMlState::UnHolding | PackMlState::Aborting
                )
                | (
                    PackMlState::UnHolding,
                    PackMlState::Execute | PackMlState::Aborting
                )
                | (
                    PackMlState::Completing,
                    PackMlState::Complete | PackMlState::Aborting
                )
                | (PackMlState::Aborting, PackMlState::Aborted)
        );
        if !allowed {
            return Err(DispatchError::invalid(format!(
                "Chuyển trạng thái PackML không hợp lệ: {:?} -> {:?}",
                self.state, to
            )));
        }
        let from = self.state;
        self.state = to;
        self.transitions.push(PackMlTransition {
            from,
            to,
            sim_time_ms,
            reason: reason.into(),
        });
        Ok(())
    }
}

/// Static station definition within a production DAG.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StationSpec {
    pub station_id: String,
    pub shop_id: String,
    pub shop_name: String,
    pub name_vi: String,
    pub metric_name: String,
    pub unit: String,
    pub target_value: i64,
    pub min_acceptable: i64,
    pub max_acceptable: i64,
    pub depends_on: Vec<String>,
    pub cycle_time_ms: u64,
    pub secondary_metrics: BTreeMap<String, i64>,
}

/// Scheduled station annotated with topological wave and critical-path timings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledStation {
    pub station_id: String,
    pub shop_id: String,
    pub shop_name: String,
    pub name_vi: String,
    pub depends_on: Vec<String>,
    pub wave: usize,
    pub cycle_time_ms: u64,
    pub start_offset_ms: u64,
    pub end_offset_ms: u64,
    pub metric_name: String,
    pub target_value: i64,
    pub min_acceptable: i64,
    pub max_acceptable: i64,
    pub unit: String,
    pub secondary_metrics: BTreeMap<String, i64>,
}

/// Stations grouped into parallel topological wave steps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveGroup {
    pub wave: usize,
    pub station_ids: Vec<String>,
}

/// Shop grouping summary for visualization.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShopSummary {
    pub id: String,
    pub name_vi: String,
    pub station_ids: Vec<String>,
}

/// Validated topological execution schedule and cycle timings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DagSchedule {
    pub ordered_stations: Vec<ScheduledStation>,
    pub waves: Vec<WaveGroup>,
    pub critical_path_cycle_time_ms: u64,
    pub nominal_sum_cycle_time_ms: u64,
}

struct XorShift64Star {
    state: u64,
}

impl XorShift64Star {
    fn new(seed: u64) -> Self {
        let mut s = seed ^ 0x9E37_79B9_7F4A_7C15_u64;
        if s == 0 {
            s = 0xD1B5_4A32_D192_ED03_u64;
        }
        let mut rng = Self { state: s };
        let _ = rng.next_u64();
        let _ = rng.next_u64();
        rng
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D_u64)
    }

    fn next_signed_bounded(&mut self, amplitude: i64) -> i64 {
        if amplitude <= 0 {
            return 0;
        }
        let span = (amplitude as u64).saturating_mul(2).saturating_add(1);
        let draw = (self.next_u64() % span) as i128;
        (draw - i128::from(amplitude)) as i64
    }
}

struct Fnv1a64 {
    hash: u64,
}

impl Fnv1a64 {
    const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;

    fn new() -> Self {
        Self {
            hash: Self::OFFSET_BASIS,
        }
    }

    fn write_bytes(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.hash ^= u64::from(byte);
            self.hash = self.hash.wrapping_mul(Self::PRIME);
        }
    }

    fn write_str(&mut self, s: &str) {
        self.write_u64(s.len() as u64);
        self.write_bytes(s.as_bytes());
    }

    fn write_u64(&mut self, val: u64) {
        self.write_bytes(&val.to_le_bytes());
    }

    fn write_i64(&mut self, val: i64) {
        self.write_bytes(&val.to_le_bytes());
    }

    fn write_option_i64(&mut self, val: Option<i64>) {
        match val {
            Some(v) => {
                self.write_bytes(&[1]);
                self.write_i64(v);
            }
            None => self.write_bytes(&[0]),
        }
    }

    fn finish_u64(self) -> u64 {
        self.hash
    }
}

fn format_digest_hex(digest: u64) -> String {
    format!("0x{digest:016x}")
}

/// Validates DAG structure against cycles, missing deps, and bounds, then schedules waves via Kahn's algorithm.
pub fn plan_dag_waves(stations: &[StationSpec]) -> Result<DagSchedule, DispatchError> {
    if stations.is_empty() {
        return Err(DispatchError::invalid(
            "Đồ thị dây chuyền sản xuất (DAG) không được rỗng.",
        ));
    }
    if stations.len() > MAX_STATIONS {
        return Err(DispatchError::new(
            "invalid_parameter",
            "Đồ thị dây chuyền chỉ hỗ trợ tối đa 128 trạm.",
        ));
    }

    let mut by_id: BTreeMap<String, &StationSpec> = BTreeMap::new();
    for spec in stations {
        if spec.station_id.trim().is_empty() {
            return Err(DispatchError::invalid("Mã trạm không được để trống."));
        }
        if spec.min_acceptable > spec.max_acceptable {
            return Err(DispatchError::invalid(format!(
                "Khoảng dung sai trạm {} không hợp lệ.",
                spec.station_id
            )));
        }
        if spec.target_value < spec.min_acceptable || spec.target_value > spec.max_acceptable {
            return Err(DispatchError::new(
                "invalid_parameter",
                format!(
                    "Giá trị mục tiêu của trạm {} ({}) phải nằm trong [{}, {}].",
                    spec.station_id, spec.target_value, spec.min_acceptable, spec.max_acceptable
                ),
            ));
        }
        if by_id.insert(spec.station_id.clone(), spec).is_some() {
            return Err(DispatchError::invalid(format!(
                "Mã trạm bị trùng lặp trong đồ thị: {}",
                spec.station_id
            )));
        }
    }

    let (unique_deps, dependents, mut in_degree) = build_dependency_maps(&by_id)?;
    let mut frontier: BTreeSet<String> = in_degree
        .iter()
        .filter(|&(_, &deg)| deg == 0)
        .map(|(id, _)| id.clone())
        .collect();

    let mut waves: Vec<WaveGroup> = Vec::new();
    let mut ordered_stations: Vec<ScheduledStation> = Vec::with_capacity(stations.len());
    let mut end_times: BTreeMap<String, u64> = BTreeMap::new();
    let mut critical_path_cycle_time_ms: u64 = 0;
    let mut nominal_sum_cycle_time_ms: u64 = 0;
    let mut visited_count: usize = 0;
    let mut wave_index: usize = 0;

    while !frontier.is_empty() {
        let current_ids: Vec<String> = frontier.iter().cloned().collect();
        let mut next_frontier: BTreeSet<String> = BTreeSet::new();

        for id in &current_ids {
            visited_count += 1;
            let spec = by_id[id];
            let deps = &unique_deps[id];
            let start_offset_ms = deps
                .iter()
                .filter_map(|dep_id| end_times.get(dep_id).copied())
                .max()
                .unwrap_or(0);
            let end_offset_ms = start_offset_ms.saturating_add(spec.cycle_time_ms);
            end_times.insert(id.clone(), end_offset_ms);
            critical_path_cycle_time_ms = critical_path_cycle_time_ms.max(end_offset_ms);
            nominal_sum_cycle_time_ms =
                nominal_sum_cycle_time_ms.saturating_add(spec.cycle_time_ms);

            ordered_stations.push(ScheduledStation {
                station_id: spec.station_id.clone(),
                shop_id: spec.shop_id.clone(),
                shop_name: spec.shop_name.clone(),
                name_vi: spec.name_vi.clone(),
                depends_on: deps.iter().cloned().collect(),
                wave: wave_index,
                cycle_time_ms: spec.cycle_time_ms,
                start_offset_ms,
                end_offset_ms,
                metric_name: spec.metric_name.clone(),
                target_value: spec.target_value,
                min_acceptable: spec.min_acceptable,
                max_acceptable: spec.max_acceptable,
                unit: spec.unit.clone(),
                secondary_metrics: spec.secondary_metrics.clone(),
            });

            if let Some(children) = dependents.get(id) {
                for child_id in children {
                    if let Some(deg) = in_degree.get_mut(child_id) {
                        *deg -= 1;
                        if *deg == 0 {
                            next_frontier.insert(child_id.clone());
                        }
                    }
                }
            }
        }

        waves.push(WaveGroup {
            wave: wave_index,
            station_ids: current_ids,
        });
        frontier = next_frontier;
        wave_index += 1;
    }

    if visited_count != stations.len() {
        let cycle_nodes: Vec<String> = in_degree
            .iter()
            .filter(|&(_, &deg)| deg > 0)
            .map(|(id, _)| id.clone())
            .collect();
        return Err(DispatchError::new(
            "invalid_dag_cycle",
            format!(
                "Phát hiện chu trình phụ thuộc (DAG cycle) tại các trạm: {}.",
                cycle_nodes.join(", ")
            ),
        ));
    }

    Ok(DagSchedule {
        ordered_stations,
        waves,
        critical_path_cycle_time_ms,
        nominal_sum_cycle_time_ms,
    })
}

type DependencyGraphMaps = (
    BTreeMap<String, BTreeSet<String>>,
    BTreeMap<String, BTreeSet<String>>,
    BTreeMap<String, usize>,
);

fn build_dependency_maps(
    by_id: &BTreeMap<String, &StationSpec>,
) -> Result<DependencyGraphMaps, DispatchError> {
    let mut unique_deps: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut dependents: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut in_degree: BTreeMap<String, usize> = BTreeMap::new();

    for id in by_id.keys() {
        unique_deps.insert(id.clone(), BTreeSet::new());
        dependents.insert(id.clone(), BTreeSet::new());
        in_degree.insert(id.clone(), 0);
    }

    for (id, spec) in by_id {
        for dep in &spec.depends_on {
            if !by_id.contains_key(dep) {
                return Err(DispatchError::invalid(format!(
                    "Trạm {id} phụ thuộc vào trạm không tồn tại: {dep}"
                )));
            }
            if dep == id {
                return Err(DispatchError::new(
                    "invalid_dag_cycle",
                    format!("Phát hiện chu trình tự phụ thuộc tại trạm {id}."),
                ));
            }
            if let Some(set) = unique_deps.get_mut(id)
                && set.insert(dep.clone())
            {
                if let Some(children) = dependents.get_mut(dep) {
                    children.insert(id.clone());
                }
                if let Some(deg) = in_degree.get_mut(id) {
                    *deg += 1;
                }
            }
        }
    }

    Ok((unique_deps, dependents, in_degree))
}

pub fn build_shops_summary(stations: &[ScheduledStation]) -> Vec<ShopSummary> {
    let shop_order = [
        "SHOP-PRESS",
        "SHOP-BIW",
        "SHOP-PAINT",
        "SHOP-POWERTRAIN",
        "SHOP-TRIM-CHASSIS",
        "SHOP-EOL",
    ];
    let mut by_shop: BTreeMap<&str, (&str, Vec<String>)> = BTreeMap::new();
    for st in stations {
        by_shop
            .entry(st.shop_id.as_str())
            .or_insert_with(|| (st.shop_name.as_str(), Vec::new()))
            .1
            .push(st.station_id.clone());
    }
    let mut shops = Vec::new();
    for shop_id in shop_order {
        if let Some((shop_name, mut ids)) = by_shop.remove(shop_id) {
            ids.sort();
            shops.push(ShopSummary {
                id: shop_id.to_owned(),
                name_vi: shop_name.to_owned(),
                station_ids: ids,
            });
        }
    }
    for (shop_id, (shop_name, mut ids)) in by_shop {
        ids.sort();
        shops.push(ShopSummary {
            id: shop_id.to_owned(),
            name_vi: shop_name.to_owned(),
            station_ids: ids,
        });
    }
    shops
}

/// Pure integer velocity-form PI closed-loop solver using `i128` SI micro-units.
fn run_integer_pi_controller(
    target: i64,
    min_acceptable: i64,
    max_acceptable: i64,
    initial_disturbance: i64,
) -> (i64, u32) {
    let target_i128 = i128::from(target);
    let min_i128 = i128::from(min_acceptable);
    let max_i128 = i128::from(max_acceptable);
    let base_disturbed = target_i128.saturating_add(i128::from(initial_disturbance));

    let mut trim: i128 = 0;
    let mut measured = base_disturbed;
    if measured >= min_i128 && measured <= max_i128 {
        return (measured as i64, 0);
    }

    let mut prev_err = target_i128.saturating_sub(measured);
    let mut steps: u32 = 0;

    while (measured < min_i128 || measured > max_i128) && steps < MAX_PI_STEPS {
        let err = target_i128.saturating_sub(measured);
        let delta_err = if steps == 0 {
            0
        } else {
            err.saturating_sub(prev_err)
        };
        let p_term = PI_KP_NUM.saturating_mul(delta_err);
        let i_term = PI_KI_NUM.saturating_mul(err);
        let mut delta_u = p_term.saturating_add(i_term) / PI_SCALE;
        if delta_u == 0 && err != 0 {
            delta_u = err.signum();
        }
        trim = trim.saturating_add(delta_u);
        measured = base_disturbed.saturating_add(trim);
        prev_err = err;
        steps += 1;
    }

    let clamped = measured.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64;
    (clamped, steps)
}

#[derive(Debug, Clone)]
struct StationAccumulator<'a> {
    spec: &'a ScheduledStation,
    executions: u64,
    last_measured: Option<i64>,
    min_measured: Option<i64>,
    max_measured: Option<i64>,
    max_abs_error: i64,
    max_correction_steps: u32,
    out_of_tolerance_count: u64,
    aborted: bool,
    skipped_on_abort: bool,
}

impl<'a> StationAccumulator<'a> {
    fn new(spec: &'a ScheduledStation) -> Self {
        Self {
            spec,
            executions: 0,
            last_measured: None,
            min_measured: None,
            max_measured: None,
            max_abs_error: 0,
            max_correction_steps: 0,
            out_of_tolerance_count: 0,
            aborted: false,
            skipped_on_abort: false,
        }
    }

    fn scale_zero_drift_runs(&mut self, runs: u64) {
        self.executions = self.executions.saturating_mul(runs);
    }

    fn record_pass(&mut self, measured: i64, correction_steps: u32) {
        self.executions = self.executions.saturating_add(1);
        self.last_measured = Some(measured);
        self.min_measured = Some(self.min_measured.map_or(measured, |m| m.min(measured)));
        self.max_measured = Some(self.max_measured.map_or(measured, |m| m.max(measured)));
        let abs_err = (i128::from(measured) - i128::from(self.spec.target_value))
            .abs()
            .min(i128::from(i64::MAX)) as i64;
        self.max_abs_error = self.max_abs_error.max(abs_err);
        self.max_correction_steps = self.max_correction_steps.max(correction_steps);
        if measured < self.spec.min_acceptable || measured > self.spec.max_acceptable {
            self.out_of_tolerance_count = self.out_of_tolerance_count.saturating_add(1);
        }
    }

    fn record_estop_abort(&mut self) {
        self.executions = self.executions.saturating_add(1);
        self.aborted = true;
    }

    fn record_tolerance_abort(&mut self, measured: i64) {
        self.executions = self.executions.saturating_add(1);
        self.last_measured = Some(measured);
        self.min_measured = Some(self.min_measured.map_or(measured, |m| m.min(measured)));
        self.max_measured = Some(self.max_measured.map_or(measured, |m| m.max(measured)));
        let abs_err = (i128::from(measured) - i128::from(self.spec.target_value))
            .abs()
            .min(i128::from(i64::MAX)) as i64;
        self.max_abs_error = self.max_abs_error.max(abs_err);
        self.out_of_tolerance_count = self.out_of_tolerance_count.saturating_add(1);
        self.aborted = true;
    }

    fn record_skipped_on_abort(&mut self) {
        self.skipped_on_abort = true;
    }

    fn status_str(&self) -> &'static str {
        if self.aborted {
            "aborted"
        } else if self.executions == 0 || self.skipped_on_abort {
            "skipped"
        } else {
            "passed"
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "stationId": self.spec.station_id,
            "shopId": self.spec.shop_id,
            "shopName": self.spec.shop_name,
            "nameVi": self.spec.name_vi,
            "dependsOn": self.spec.depends_on,
            "wave": self.spec.wave,
            "cycleTimeMs": self.spec.cycle_time_ms,
            "metricName": self.spec.metric_name,
            "targetValue": self.spec.target_value,
            "minAcceptable": self.spec.min_acceptable,
            "maxAcceptable": self.spec.max_acceptable,
            "unit": self.spec.unit,
            "executions": self.executions,
            "lastMeasured": self.last_measured,
            "minMeasured": self.min_measured,
            "maxMeasured": self.max_measured,
            "maxAbsError": self.max_abs_error,
            "maxCorrectionSteps": self.max_correction_steps,
            "outOfToleranceCount": self.out_of_tolerance_count,
            "secondaryMetrics": self.spec.secondary_metrics,
            "status": self.status_str(),
        })
    }
}

/// Runs the canonical 6-shop, 18-station automotive DAG orchestrator batch simulation.
pub fn run_automotive_batch(payload: &Value) -> Result<Value, DispatchError> {
    let schedule = cached_automotive_schedule()?;
    let known_stations: BTreeSet<String> = schedule
        .ordered_stations
        .iter()
        .map(|s| s.station_id.clone())
        .collect();
    let default_station = schedule
        .ordered_stations
        .first()
        .map(|s| s.station_id.as_str())
        .unwrap_or("ST-01");
    let (runs, mode, seed, requested_disturbance, fault_injection) =
        parse_run_params(payload, &known_stations, default_station)?;

    if matches!(
        fault_injection.as_ref().map(|f| &f.fault_type),
        Some(FaultType::DagCycle)
    ) {
        let mut cyclic_specs = automotive_factory_v1();
        if let (Some(first), Some(last)) = (
            cyclic_specs.first_mut(),
            automotive_factory_v1().last().map(|s| s.station_id.clone()),
        ) {
            first.depends_on.push(last);
        }
        plan_dag_waves(&cyclic_specs)?;
        return Err(DispatchError::new(
            "invalid_dag_cycle",
            "Phát hiện chu trình phụ thuộc trong đồ thị DAG.",
        ));
    }

    execute_scheduled_batch(
        AUTOMOTIVE_PIPELINE_ID,
        AUTOMOTIVE_PIPELINE_NAME_VI,
        schedule,
        runs,
        mode,
        seed,
        requested_disturbance,
        fault_injection,
    )
}

/// Validates and runs a caller-defined multi-station production DAG batch simulation.
pub fn run_custom_dag_batch(payload: &Value) -> Result<Value, DispatchError> {
    let (pipeline_id, name_vi, base_specs) = parse_custom_pipeline_specs(payload)?;
    let known_stations: BTreeSet<String> =
        base_specs.iter().map(|s| s.station_id.clone()).collect();
    let default_station = base_specs
        .first()
        .map(|s| s.station_id.as_str())
        .unwrap_or("ST-01");
    let (runs, mode, seed, requested_disturbance, fault_injection) =
        parse_run_params(payload, &known_stations, default_station)?;

    if matches!(
        fault_injection.as_ref().map(|f| &f.fault_type),
        Some(FaultType::DagCycle)
    ) {
        let mut cyclic_specs = base_specs.to_vec();
        let last_id = cyclic_specs.last().map(|s| s.station_id.clone());
        if let (Some(first), Some(last)) = (cyclic_specs.first_mut(), last_id) {
            first.depends_on.push(last);
        }
        plan_dag_waves(&cyclic_specs)?;
        return Err(DispatchError::new(
            "invalid_dag_cycle",
            "Phát hiện chu trình phụ thuộc trong đồ thị DAG.",
        ));
    }

    let schedule = plan_dag_waves(&base_specs)?;
    execute_scheduled_batch(
        &pipeline_id,
        &name_vi,
        &schedule,
        runs,
        mode,
        seed,
        requested_disturbance,
        fault_injection,
    )
}

struct VehicleRunOutcome {
    aborted_station: Option<String>,
    abort_reason: Option<String>,
    elapsed_ms: u64,
    digest: u64,
    out_of_tolerance: u64,
}

#[allow(clippy::too_many_arguments)]
fn execute_single_vehicle(
    pipeline_id: &str,
    run_idx: u64,
    effective_disturbance_level: u64,
    fault_injection: Option<&FaultInjection>,
    rng: &mut XorShift64Star,
    accumulators: &mut [StationAccumulator<'_>],
) -> VehicleRunOutcome {
    let mut hasher = Fnv1a64::new();
    hasher.write_str(pipeline_id);
    let mut aborted_station: Option<String> = None;
    let mut abort_reason: Option<String> = None;
    let mut elapsed_ms: u64 = 0;
    let mut out_of_tolerance: u64 = 0;

    for acc in accumulators {
        if aborted_station.is_some() {
            acc.record_skipped_on_abort();
            hasher.write_str(&acc.spec.station_id);
            hasher.write_u64(acc.spec.wave as u64);
            hasher.write_str("skipped");
            hasher.write_option_i64(None);
            hasher.write_u64(0);
            continue;
        }

        let fault_here = fault_injection.and_then(|fi| {
            (fi.run_index == run_idx && fi.station_id == acc.spec.station_id)
                .then_some(&fi.fault_type)
        });

        if let Some(FaultType::Estop) = fault_here {
            acc.record_estop_abort();
            aborted_station = Some(acc.spec.station_id.clone());
            abort_reason = Some(format!(
                "Diễn tập dừng khẩn cấp E-Stop tại trạm {} ({})",
                acc.spec.station_id, acc.spec.name_vi
            ));
            elapsed_ms = elapsed_ms.max(acc.spec.start_offset_ms);
            hasher.write_str(&acc.spec.station_id);
            hasher.write_u64(acc.spec.wave as u64);
            hasher.write_str("aborted");
            hasher.write_option_i64(None);
            hasher.write_u64(0);
            continue;
        }

        if let Some(FaultType::ToleranceBreach) = fault_here {
            let breach_val = acc
                .spec
                .max_acceptable
                .checked_add(1000)
                .unwrap_or_else(|| acc.spec.min_acceptable.saturating_sub(1000));
            acc.record_tolerance_abort(breach_val);
            out_of_tolerance = out_of_tolerance.saturating_add(1);
            aborted_station = Some(acc.spec.station_id.clone());
            abort_reason = Some(format!(
                "Diễn tập vượt ngưỡng dung sai tại trạm {} ({}): đo={}, cho phép=[{}, {}]",
                acc.spec.station_id,
                acc.spec.name_vi,
                breach_val,
                acc.spec.min_acceptable,
                acc.spec.max_acceptable
            ));
            elapsed_ms = elapsed_ms.max(acc.spec.end_offset_ms);
            hasher.write_str(&acc.spec.station_id);
            hasher.write_u64(acc.spec.wave as u64);
            hasher.write_str("aborted");
            hasher.write_option_i64(Some(breach_val));
            hasher.write_u64(0);
            continue;
        }

        let disturbance = if effective_disturbance_level == 0 {
            0_i64
        } else {
            let half_tol =
                (i128::from(acc.spec.max_acceptable) - i128::from(acc.spec.min_acceptable)) / 2;
            let effective_scale = half_tol.max(1);
            let amplitude = ((effective_scale
                .saturating_mul(4)
                .saturating_mul(i128::from(effective_disturbance_level))
                .saturating_add(99))
                / 100)
                .min(i128::from(i64::MAX)) as i64;
            rng.next_signed_bounded(amplitude)
        };

        let (measured, correction_steps) = if effective_disturbance_level == 0 {
            (acc.spec.target_value, 0)
        } else {
            run_integer_pi_controller(
                acc.spec.target_value,
                acc.spec.min_acceptable,
                acc.spec.max_acceptable,
                disturbance,
            )
        };

        acc.record_pass(measured, correction_steps);
        if measured < acc.spec.min_acceptable || measured > acc.spec.max_acceptable {
            out_of_tolerance = out_of_tolerance.saturating_add(1);
        }
        elapsed_ms = elapsed_ms.max(acc.spec.end_offset_ms);

        hasher.write_str(&acc.spec.station_id);
        hasher.write_u64(acc.spec.wave as u64);
        hasher.write_u64(acc.spec.start_offset_ms);
        hasher.write_u64(acc.spec.end_offset_ms);
        hasher.write_str("passed");
        hasher.write_option_i64(Some(measured));
        hasher.write_u64(u64::from(correction_steps));
        for (k, v) in &acc.spec.secondary_metrics {
            hasher.write_str(k);
            hasher.write_i64(*v);
        }
    }

    hasher.write_str(if aborted_station.is_some() {
        "aborted"
    } else {
        "complete"
    });

    VehicleRunOutcome {
        aborted_station,
        abort_reason,
        elapsed_ms,
        digest: hasher.finish_u64(),
        out_of_tolerance,
    }
}

#[allow(clippy::too_many_arguments)]
fn execute_scheduled_batch(
    pipeline_id: &str,
    pipeline_name_vi: &str,
    schedule: &DagSchedule,
    runs: u64,
    mode: ControlMode,
    seed: u64,
    requested_disturbance: u64,
    fault_injection: Option<FaultInjection>,
) -> Result<Value, DispatchError> {
    let effective_disturbance_level = match mode {
        ControlMode::ZeroDrift => 0,
        ControlMode::ToleranceControlled => requested_disturbance,
    };

    let mut packml = PackMlMachine::new();
    packml.transition(
        PackMlState::Starting,
        0,
        format!(
            "Khởi tạo chu trình sản xuất {} ({} trạm)",
            pipeline_id,
            schedule.ordered_stations.len()
        ),
    )?;
    packml.transition(
        PackMlState::Execute,
        0,
        "Bắt đầu thực thi các nhịp sóng tô-pô DAG",
    )?;

    let mut rng = XorShift64Star::new(seed);
    let mut accumulators: Vec<StationAccumulator<'_>> = schedule
        .ordered_stations
        .iter()
        .map(StationAccumulator::new)
        .collect();

    let mut completed_vehicles: u64 = 0;
    let mut aborted_at_run: Option<u64> = None;
    let mut aborted_at_station: Option<String> = None;
    let mut abort_reason: Option<String> = None;
    let mut virtual_sim_time_ms: u64 = 0;
    let mut reference_digest_u64: Option<u64> = None;
    let mut digest_mismatch_count: u64 = 0;
    let mut total_out_of_tolerance: u64 = 0;
    let mut sample_vehicles: Vec<Value> = Vec::new();

    if effective_disturbance_level == 0 && fault_injection.is_none() {
        // Exact Zero-Drift O(N_stations) invariant fast path
        let canonical =
            execute_single_vehicle(pipeline_id, 0, 0, None, &mut rng, &mut accumulators);
        for acc in &mut accumulators {
            acc.scale_zero_drift_runs(runs);
        }
        completed_vehicles = runs;
        virtual_sim_time_ms = canonical.elapsed_ms.saturating_mul(runs);
        reference_digest_u64 = Some(canonical.digest);
        total_out_of_tolerance = canonical.out_of_tolerance.saturating_mul(runs);
        let hex = format_digest_hex(canonical.digest);
        for run_idx in 0..runs {
            if run_idx < 5 || run_idx + 1 == runs {
                sample_vehicles.push(json!({
                    "runIndex": run_idx,
                    "status": "complete",
                    "stateDigest": hex,
                    "simTimeMs": canonical.elapsed_ms,
                    "abortedAtStation": Value::Null,
                }));
            }
        }
    } else {
        for run_idx in 0..runs {
            let outcome = execute_single_vehicle(
                pipeline_id,
                run_idx,
                effective_disturbance_level,
                fault_injection.as_ref(),
                &mut rng,
                &mut accumulators,
            );

            total_out_of_tolerance =
                total_out_of_tolerance.saturating_add(outcome.out_of_tolerance);
            virtual_sim_time_ms = virtual_sim_time_ms.saturating_add(outcome.elapsed_ms);

            match reference_digest_u64 {
                None => reference_digest_u64 = Some(outcome.digest),
                Some(ref_d) if ref_d != outcome.digest => {
                    digest_mismatch_count = digest_mismatch_count.saturating_add(1);
                }
                Some(_) => {}
            }

            let vehicle_aborted = outcome.aborted_station.is_some();
            if run_idx < 5 || run_idx + 1 == runs || vehicle_aborted {
                sample_vehicles.push(json!({
                    "runIndex": run_idx,
                    "status": if vehicle_aborted { "aborted" } else { "complete" },
                    "stateDigest": format_digest_hex(outcome.digest),
                    "simTimeMs": outcome.elapsed_ms,
                    "abortedAtStation": outcome.aborted_station,
                }));
            }

            if vehicle_aborted {
                aborted_at_run = Some(run_idx);
                aborted_at_station = outcome.aborted_station;
                abort_reason = outcome.abort_reason;
                let reason_text = abort_reason
                    .clone()
                    .unwrap_or_else(|| "Dây chuyền dừng khẩn cấp.".to_owned());
                packml.transition(
                    PackMlState::Aborting,
                    virtual_sim_time_ms,
                    reason_text.clone(),
                )?;
                packml.transition(PackMlState::Aborted, virtual_sim_time_ms, reason_text)?;
                break;
            }

            completed_vehicles = completed_vehicles.saturating_add(1);
        }
    }

    if aborted_at_station.is_none() {
        packml.transition(
            PackMlState::Completing,
            virtual_sim_time_ms,
            "Hoàn tất toàn bộ xe trong lô sản xuất",
        )?;
        packml.transition(
            PackMlState::Complete,
            virtual_sim_time_ms,
            "Lô sản xuất đạt trạng thái Complete",
        )?;
    }

    let max_repeatability_error: i64 = accumulators
        .iter()
        .filter_map(|acc| match (acc.min_measured, acc.max_measured) {
            (Some(min_v), Some(max_v)) => {
                Some((i128::from(max_v) - i128::from(min_v)).min(i128::from(i64::MAX)) as i64)
            }
            _ => None,
        })
        .max()
        .unwrap_or(0);

    let max_error_from_target: i64 = accumulators
        .iter()
        .map(|acc| acc.max_abs_error)
        .max()
        .unwrap_or(0);

    let within_tolerance_all_runs = aborted_at_station.is_none() && total_out_of_tolerance == 0;
    let zero_drift_verified = aborted_at_station.is_none()
        && completed_vehicles == runs
        && max_repeatability_error == 0
        && max_error_from_target == 0
        && digest_mismatch_count == 0
        && total_out_of_tolerance == 0;

    let (
        oee_bps,
        availability_bps,
        quality_bps,
        bottleneck_station_id,
        bottleneck_shop_id,
        shop_metrics,
    ) = compute_integer_oee_and_bottleneck(
        &accumulators,
        runs,
        completed_vehicles,
        total_out_of_tolerance,
        schedule.critical_path_cycle_time_ms,
    );

    Ok(json!({
        "pipelineId": pipeline_id,
        "nameVi": pipeline_name_vi,
        "status": if aborted_at_station.is_some() { "aborted" } else { "complete" },
        "packmlState": packml.state(),
        "packmlTransitions": packml.transitions(),
        "mode": mode.as_str(),
        "requestedRuns": runs,
        "completedVehicles": completed_vehicles,
        "maxRepeatabilityError": max_repeatability_error,
        "zeroDriftVerified": zero_drift_verified,
        "outOfToleranceCount": total_out_of_tolerance,
        "withinToleranceAllRuns": within_tolerance_all_runs,
        "referenceDigest": format_digest_hex(reference_digest_u64.unwrap_or(0)),
        "digestMismatchCount": digest_mismatch_count,
        "criticalPathCycleTimeMs": schedule.critical_path_cycle_time_ms,
        "virtualSimTimeMs": virtual_sim_time_ms,
        "oeeBps": oee_bps,
        "availabilityBps": availability_bps,
        "qualityBps": quality_bps,
        "bottleneckStationId": bottleneck_station_id,
        "bottleneckShopId": bottleneck_shop_id,
        "shopMetrics": shop_metrics,
        "waveCount": schedule.waves.len(),
        "shops": build_shops_summary(&schedule.ordered_stations),
        "waves": schedule.waves,
        "seed": seed,
        "effectiveDisturbanceLevel": effective_disturbance_level,
        "abortedAtRun": aborted_at_run,
        "abortedAtStation": aborted_at_station,
        "abortReason": abort_reason,
        "stationSummaries": accumulators.iter().map(StationAccumulator::to_json).collect::<Vec<Value>>(),
        "sampleVehicles": sample_vehicles,
    }))
}

fn compute_integer_oee_and_bottleneck(
    accumulators: &[StationAccumulator<'_>],
    runs: u64,
    completed_vehicles: u64,
    total_out_of_tolerance: u64,
    critical_path_cycle_time_ms: u64,
) -> (u64, u64, u64, String, String, Vec<Value>) {
    let availability_bps = completed_vehicles
        .saturating_mul(10_000)
        .checked_div(runs)
        .unwrap_or(0);
    let total_executions: u64 = accumulators
        .iter()
        .fold(0_u64, |sum, a| sum.saturating_add(a.executions));
    let passed = total_executions.saturating_sub(total_out_of_tolerance);
    let quality_bps = passed
        .saturating_mul(10_000)
        .checked_div(total_executions)
        .unwrap_or(0);
    let oee_bps = (availability_bps.saturating_mul(quality_bps)) / 10_000;

    let mut bottleneck_station_id = String::new();
    let mut bottleneck_shop_id = String::new();
    let mut bottleneck_cycle: u64 = 0;

    struct ShopAgg<'b> {
        name_vi: &'b str,
        station_count: u64,
        total_cycle_ms: u64,
        bottleneck_st: &'b str,
        bottleneck_ms: u64,
        executions: u64,
        out_of_tol: u64,
    }
    let mut by_shop: BTreeMap<&str, ShopAgg<'_>> = BTreeMap::new();

    for acc in accumulators {
        if acc.spec.cycle_time_ms >= bottleneck_cycle {
            bottleneck_cycle = acc.spec.cycle_time_ms;
            bottleneck_station_id = acc.spec.station_id.clone();
            bottleneck_shop_id = acc.spec.shop_id.clone();
        }
        let entry = by_shop
            .entry(acc.spec.shop_id.as_str())
            .or_insert_with(|| ShopAgg {
                name_vi: acc.spec.shop_name.as_str(),
                station_count: 0,
                total_cycle_ms: 0,
                bottleneck_st: acc.spec.station_id.as_str(),
                bottleneck_ms: 0,
                executions: 0,
                out_of_tol: 0,
            });
        entry.station_count += 1;
        entry.total_cycle_ms = entry.total_cycle_ms.saturating_add(acc.spec.cycle_time_ms);
        entry.executions = entry.executions.saturating_add(acc.executions);
        entry.out_of_tol = entry.out_of_tol.saturating_add(acc.out_of_tolerance_count);
        if acc.spec.cycle_time_ms >= entry.bottleneck_ms {
            entry.bottleneck_ms = acc.spec.cycle_time_ms;
            entry.bottleneck_st = acc.spec.station_id.as_str();
        }
    }

    let shop_metrics: Vec<Value> = by_shop
        .into_iter()
        .map(|(shop_id, agg)| {
            let shop_quality_bps = agg
                .executions
                .saturating_sub(agg.out_of_tol)
                .saturating_mul(10_000)
                .checked_div(agg.executions)
                .unwrap_or(0);
            let critical_share_bps = agg
                .total_cycle_ms
                .saturating_mul(10_000)
                .checked_div(critical_path_cycle_time_ms)
                .unwrap_or(0);
            json!({
                "shopId": shop_id,
                "nameVi": agg.name_vi,
                "stationCount": agg.station_count,
                "totalCycleTimeMs": agg.total_cycle_ms,
                "bottleneckStationId": agg.bottleneck_st,
                "bottleneckCycleTimeMs": agg.bottleneck_ms,
                "qualityBps": shop_quality_bps,
                "criticalShareBps": critical_share_bps,
            })
        })
        .collect();

    (
        oee_bps,
        availability_bps,
        quality_bps,
        bottleneck_station_id,
        bottleneck_shop_id,
        shop_metrics,
    )
}
