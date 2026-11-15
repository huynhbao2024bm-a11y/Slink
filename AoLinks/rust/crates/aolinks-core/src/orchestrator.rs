use crate::DispatchError;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub const AUTOMOTIVE_PIPELINE_ID: &str = "automotive_factory_v1";
pub const AUTOMOTIVE_PIPELINE_NAME_VI: &str =
    "Dây chuyền Sản xuất Ô tô Toàn trình (6 Phân xưởng · 18 Trạm)";
const MAX_BATCH_RUNS: u64 = 1000;
const MAX_DISTURBANCE_LEVEL: u64 = 100;
const PI_SCALE: i128 = 1000;
const PI_KP_NUM: i128 = 150;
const PI_KI_NUM: i128 = 700;
const MAX_PI_STEPS: u32 = 64;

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackMlTransition {
    pub from: PackMlState,
    pub to: PackMlState,
    pub sim_time_ms: u64,
    pub reason: String,
}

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
                | (PackMlState::Holding, PackMlState::Held | PackMlState::Aborting)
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveGroup {
    pub wave: usize,
    pub station_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShopSummary {
    pub id: String,
    pub name_vi: String,
    pub station_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DagSchedule {
    pub ordered_stations: Vec<ScheduledStation>,
    pub waves: Vec<WaveGroup>,
    pub critical_path_cycle_time_ms: u64,
    pub nominal_sum_cycle_time_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ControlMode {
    ZeroDrift,
    ToleranceControlled,
}

impl ControlMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::ZeroDrift => "zero_drift",
            Self::ToleranceControlled => "tolerance_controlled",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum FaultType {
    Estop,
    ToleranceBreach,
    DagCycle,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FaultInjection {
    fault_type: FaultType,
    station_id: String,
    run_index: u64,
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

    fn finish_hex(self) -> String {
        format!("0x{:016x}", self.hash)
    }
}

fn shop_name_for(shop_id: &str) -> &'static str {
    match shop_id {
        "SHOP-PRESS" => "Xưởng Dập (Press)",
        "SHOP-BIW" => "Xưởng Hàn Thân Vỏ (BIW)",
        "SHOP-PAINT" => "Xưởng Sơn (Paint)",
        "SHOP-POWERTRAIN" => "Xưởng Động lực & Pin HV (Powertrain)",
        "SHOP-TRIM-CHASSIS" => "Xưởng Lắp ráp & Hợp nhất (Trim & Chassis)",
        "SHOP-EOL" => "Xưởng Kiểm định Xuất xưởng (EOL)",
        _ => "Phân xưởng Khác",
    }
}

#[allow(clippy::too_many_arguments)]
fn station(
    station_id: &str,
    shop_id: &str,
    name_vi: &str,
    metric_name: &str,
    unit: &str,
    target_value: i64,
    min_acceptable: i64,
    max_acceptable: i64,
    depends_on: &[&str],
    cycle_time_ms: u64,
    secondary: &[(&str, i64)],
) -> StationSpec {
    let mut secondary_metrics = BTreeMap::new();
    for (k, v) in secondary {
        secondary_metrics.insert((*k).to_owned(), *v);
    }
    StationSpec {
        station_id: station_id.to_owned(),
        shop_id: shop_id.to_owned(),
        shop_name: shop_name_for(shop_id).to_owned(),
        name_vi: name_vi.to_owned(),
        metric_name: metric_name.to_owned(),
        unit: unit.to_owned(),
        target_value,
        min_acceptable,
        max_acceptable,
        depends_on: depends_on.iter().map(|s| (*s).to_owned()).collect(),
        cycle_time_ms,
        secondary_metrics,
    }
}

pub fn automotive_factory_v1() -> Vec<StationSpec> {
    vec![
        station(
            "ST-01",
            "SHOP-PRESS",
            "Cắt phôi thép (Blanking)",
            "sheet_thickness_um",
            "µm",
            800,
            795,
            805,
            &[],
            1200,
            &[],
        ),
        station(
            "ST-02",
            "SHOP-PRESS",
            "Dập thân vỏ 2000 tấn (Stamping)",
            "draw_depth_um",
            "µm",
            450_000,
            449_980,
            450_020,
            &["ST-01"],
            2500,
            &[],
        ),
        station(
            "ST-03",
            "SHOP-BIW",
            "Định vị khung gầm (Underbody Jig)",
            "datum_alignment_error_um",
            "µm",
            0,
            -50,
            50,
            &["ST-02"],
            1800,
            &[],
        ),
        station(
            "ST-04",
            "SHOP-BIW",
            "Hàn điểm Robot 328 mối (Spot Welding)",
            "weld_nugget_diameter_um",
            "µm",
            5500,
            5200,
            5800,
            &["ST-03"],
            4200,
            &[("spot_welds_completed", 328)],
        ),
        station(
            "ST-05",
            "SHOP-BIW",
            "Đo quét Laser 3D CMM (Body Geometry)",
            "body_geometry_deviation_um",
            "µm",
            0,
            -100,
            100,
            &["ST-04"],
            1500,
            &[],
        ),
        station(
            "ST-06",
            "SHOP-PAINT",
            "Sơn nhúng tĩnh điện E-Coat",
            "ecoat_thickness_um",
            "µm",
            22,
            20,
            24,
            &["ST-05"],
            3000,
            &[],
        ),
        station(
            "ST-07",
            "SHOP-PAINT",
            "Phun sơn màu & sơn bóng (Base/Clearcoat)",
            "total_paint_thickness_um",
            "µm",
            110,
            105,
            115,
            &["ST-06"],
            3600,
            &[],
        ),
        station(
            "ST-08",
            "SHOP-PAINT",
            "Lò sấy sơn ổn định nhiệt (Curing Oven)",
            "oven_temp_cdeg_c",
            "0.01°C",
            14_000,
            13_900,
            14_100,
            &["ST-07"],
            4000,
            &[],
        ),
        station(
            "ST-09",
            "SHOP-POWERTRAIN",
            "Lắp rô-to Động cơ điện (E-Motor)",
            "rotor_airgap_um",
            "µm",
            500,
            490,
            510,
            &[],
            2200,
            &[],
        ),
        station(
            "ST-10",
            "SHOP-POWERTRAIN",
            "Kiểm tra khối Pin cao áp (HV Battery)",
            "pack_voltage_mv",
            "mV",
            355_200,
            355_008,
            355_392,
            &["ST-09"],
            3100,
            &[],
        ),
        station(
            "ST-11",
            "SHOP-POWERTRAIN",
            "Siết mô-men khung phụ (Chassis Subframe)",
            "subframe_torque_mnm",
            "mN·m",
            120_000,
            119_500,
            120_500,
            &["ST-10"],
            2400,
            &[],
        ),
        station(
            "ST-12",
            "SHOP-TRIM-CHASSIS",
            "Lắp buồng lái & Dán kính (Cockpit/Glazing)",
            "glass_placement_error_um",
            "µm",
            0,
            -80,
            80,
            &["ST-08"],
            2800,
            &[],
        ),
        station(
            "ST-13",
            "SHOP-TRIM-CHASSIS",
            "Hợp nhất Thân vỏ - Khung gầm (Marriage Barrier)",
            "marriage_bolt_torque_mnm",
            "mN·m",
            145_000,
            144_500,
            145_500,
            &["ST-12", "ST-11"],
            3500,
            &[("bolts_fastened", 24)],
        ),
        station(
            "ST-14",
            "SHOP-TRIM-CHASSIS",
            "Lắp bánh xe & Nạp dung dịch (Wheel/Fluid)",
            "lug_nut_torque_mnm",
            "mN·m",
            130_000,
            129_500,
            130_500,
            &["ST-13"],
            2000,
            &[],
        ),
        station(
            "ST-15",
            "SHOP-EOL",
            "Hiệu chỉnh ADAS & Góc đặt bánh (Alignment)",
            "toe_angle_mdeg",
            "mdeg",
            0,
            -20,
            20,
            &["ST-14"],
            1900,
            &[],
        ),
        station(
            "ST-16",
            "SHOP-EOL",
            "Thử phanh động lực (Brake Dyno)",
            "brake_balance_diff_permille",
            "‰",
            0,
            0,
            10,
            &["ST-15"],
            2600,
            &[],
        ),
        station(
            "ST-17",
            "SHOP-EOL",
            "Thử kín nước & Cách điện cao áp (Water/Hi-Pot)",
            "cabin_pressure_drop_pa",
            "Pa",
            2,
            0,
            10,
            &["ST-16"],
            1700,
            &[],
        ),
        station(
            "ST-18",
            "SHOP-EOL",
            "Cổng Kiểm định Chất lượng Cuối (Final Quality Gate)",
            "eol_defect_count",
            "lỗi",
            0,
            0,
            0,
            &["ST-17"],
            1000,
            &[],
        ),
    ]
}

pub fn plan_dag_waves(stations: &[StationSpec]) -> Result<DagSchedule, DispatchError> {
    if stations.is_empty() {
        return Err(DispatchError::invalid(
            "Đồ thị dây chuyền sản xuất (DAG) không được rỗng.",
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
        if by_id.insert(spec.station_id.clone(), spec).is_some() {
            return Err(DispatchError::invalid(format!(
                "Mã trạm bị trùng lặp trong đồ thị: {}",
                spec.station_id
            )));
        }
    }

    let mut unique_deps: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut dependents: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut in_degree: BTreeMap<String, usize> = BTreeMap::new();

    for id in by_id.keys() {
        unique_deps.insert(id.clone(), BTreeSet::new());
        dependents.insert(id.clone(), BTreeSet::new());
        in_degree.insert(id.clone(), 0);
    }

    for (id, spec) in &by_id {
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
            if let Some(set) = unique_deps.get_mut(id) {
                if set.insert(dep.clone()) {
                    if let Some(children) = dependents.get_mut(dep) {
                        children.insert(id.clone());
                    }
                    if let Some(deg) = in_degree.get_mut(id) {
                        *deg += 1;
                    }
                }
            }
        }
    }

    let mut frontier: BTreeSet<String> = in_degree
        .iter()
        .filter_map(|(id, &deg)| (deg == 0).then(|| id.clone()))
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
            .filter_map(|(id, &deg)| (deg > 0).then(|| id.clone()))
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

fn build_shops_summary(stations: &[ScheduledStation]) -> Vec<ShopSummary> {
    let shop_order = [
        "SHOP-PRESS",
        "SHOP-BIW",
        "SHOP-PAINT",
        "SHOP-POWERTRAIN",
        "SHOP-TRIM-CHASSIS",
        "SHOP-EOL",
    ];
    let mut by_shop: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for st in stations {
        by_shop
            .entry(st.shop_id.as_str())
            .or_default()
            .push(st.station_id.clone());
    }
    let mut shops = Vec::new();
    for shop_id in shop_order {
        if let Some(mut ids) = by_shop.remove(shop_id) {
            ids.sort();
            shops.push(ShopSummary {
                id: shop_id.to_owned(),
                name_vi: shop_name_for(shop_id).to_owned(),
                station_ids: ids,
            });
        }
    }
    for (shop_id, mut ids) in by_shop {
        ids.sort();
        shops.push(ShopSummary {
            id: shop_id.to_owned(),
            name_vi: shop_name_for(shop_id).to_owned(),
            station_ids: ids,
        });
    }
    shops
}

pub fn automotive_blueprint_value() -> Result<Value, DispatchError> {
    let specs = automotive_factory_v1();
    let schedule = plan_dag_waves(&specs)?;
    let shops = build_shops_summary(&schedule.ordered_stations);
    Ok(json!({
        "pipelineId": AUTOMOTIVE_PIPELINE_ID,
        "nameVi": AUTOMOTIVE_PIPELINE_NAME_VI,
        "criticalPathCycleTimeMs": schedule.critical_path_cycle_time_ms,
        "nominalSumCycleTimeMs": schedule.nominal_sum_cycle_time_ms,
        "waveCount": schedule.waves.len(),
        "shops": shops,
        "waves": schedule.waves,
        "stations": schedule.ordered_stations,
    }))
}

/// Pure integer velocity-form PI closed-loop step solver using `i128` SI micro-units.
/// Converges monotonically to `[min_acceptable, max_acceptable]` without overshoot or floating-point drift.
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

    // Clamp only if physical domain prevents negative values while inside zero-bounded gate
    let clamped = measured.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64;
    (clamped, steps)
}

fn parse_run_params(
    payload: &Value,
    known_stations: &BTreeSet<String>,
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

    let fault_injection = match obj.get("faultInjection") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let fi_obj = v.as_object().ok_or_else(|| {
                DispatchError::new(
                    "invalid_parameter",
                    "'faultInjection' phải là đối tượng JSON hoặc null.",
                )
            })?;
            let fault_type_str = fi_obj
                .get("type")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    DispatchError::new(
                        "invalid_parameter",
                        "Thiếu loại lỗi 'faultInjection.type'.",
                    )
                })?;
            let fault_type = match fault_type_str {
                "estop" => FaultType::Estop,
                "tolerance_breach" => FaultType::ToleranceBreach,
                "dag_cycle" => FaultType::DagCycle,
                _ => {
                    return Err(DispatchError::new(
                        "invalid_parameter",
                        "Loại lỗi 'faultInjection.type' chỉ hỗ trợ 'estop', 'tolerance_breach' hoặc 'dag_cycle'.",
                    ));
                }
            };

            let default_station = match fault_type {
                FaultType::Estop => "ST-13",
                FaultType::ToleranceBreach => "ST-04",
                FaultType::DagCycle => "ST-01",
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

            Some(FaultInjection {
                fault_type,
                station_id,
                run_index,
            })
        }
    };

    Ok((runs, mode, seed, disturbance_level, fault_injection))
}

#[derive(Debug, Clone)]
struct StationAccumulator {
    spec: ScheduledStation,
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

impl StationAccumulator {
    fn new(spec: ScheduledStation) -> Self {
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

pub fn run_automotive_batch(payload: &Value) -> Result<Value, DispatchError> {
    let base_specs = automotive_factory_v1();
    let known_stations: BTreeSet<String> =
        base_specs.iter().map(|s| s.station_id.clone()).collect();
    let (runs, mode, seed, requested_disturbance, fault_injection) =
        parse_run_params(payload, &known_stations)?;

    if matches!(
        fault_injection.as_ref().map(|f| &f.fault_type),
        Some(FaultType::DagCycle)
    ) {
        let mut cyclic_specs = base_specs.clone();
        if let Some(first) = cyclic_specs.first_mut() {
            first.depends_on.push("ST-18".to_owned());
        }
        plan_dag_waves(&cyclic_specs)?;
        return Err(DispatchError::new(
            "invalid_dag_cycle",
            "Phát hiện chu trình phụ thuộc trong đồ thị DAG.",
        ));
    }

    let schedule = plan_dag_waves(&base_specs)?;
    let effective_disturbance_level = match mode {
        ControlMode::ZeroDrift => 0,
        ControlMode::ToleranceControlled => requested_disturbance,
    };

    let mut packml = PackMlMachine::new();
    packml.transition(
        PackMlState::Starting,
        0,
        "Khởi tạo chu trình sản xuất ô tô 6 phân xưởng · 18 trạm",
    )?;
    packml.transition(
        PackMlState::Execute,
        0,
        "Bắt đầu thực thi các nhịp sóng tô-pô DAG",
    )?;

    let mut rng = XorShift64Star::new(seed);
    let mut accumulators: Vec<StationAccumulator> = schedule
        .ordered_stations
        .iter()
        .cloned()
        .map(StationAccumulator::new)
        .collect();

    let mut completed_vehicles: u64 = 0;
    let mut aborted_at_run: Option<u64> = None;
    let mut aborted_at_station: Option<String> = None;
    let mut abort_reason: Option<String> = None;
    let mut virtual_sim_time_ms: u64 = 0;
    let mut reference_digest: Option<String> = None;
    let mut digest_mismatch_count: u64 = 0;
    let mut total_out_of_tolerance: u64 = 0;
    let mut sample_vehicles: Vec<Value> = Vec::new();

    for run_idx in 0..runs {
        let mut hasher = Fnv1a64::new();
        hasher.write_str(AUTOMOTIVE_PIPELINE_ID);
        let mut vehicle_aborted = false;
        let mut vehicle_abort_station: Option<String> = None;
        let mut vehicle_elapsed_ms: u64 = 0;

        for acc in &mut accumulators {
            if vehicle_aborted {
                // Downstream stations remain unexecuted after an abort
                acc.record_skipped_on_abort();
                hasher.write_str(&acc.spec.station_id);
                hasher.write_u64(acc.spec.wave as u64);
                hasher.write_str("skipped");
                hasher.write_option_i64(None);
                hasher.write_u64(0);
                continue;
            }

            let fault_here = fault_injection.as_ref().and_then(|fi| {
                (fi.run_index == run_idx && fi.station_id == acc.spec.station_id)
                    .then_some(&fi.fault_type)
            });

            if let Some(FaultType::Estop) = fault_here {
                acc.record_estop_abort();
                vehicle_aborted = true;
                vehicle_abort_station = Some(acc.spec.station_id.clone());
                vehicle_elapsed_ms = vehicle_elapsed_ms.max(acc.spec.start_offset_ms);
                aborted_at_run = Some(run_idx);
                aborted_at_station = Some(acc.spec.station_id.clone());
                abort_reason = Some(format!(
                    "Diễn tập dừng khẩn cấp E-Stop tại trạm {} ({})",
                    acc.spec.station_id, acc.spec.name_vi
                ));

                hasher.write_str(&acc.spec.station_id);
                hasher.write_u64(acc.spec.wave as u64);
                hasher.write_str("aborted");
                hasher.write_option_i64(None);
                hasher.write_u64(0);
                continue;
            }

            if let Some(FaultType::ToleranceBreach) = fault_here {
                let breach_val = acc.spec.max_acceptable.saturating_add(1000);
                acc.record_tolerance_abort(breach_val);
                total_out_of_tolerance = total_out_of_tolerance.saturating_add(1);
                vehicle_aborted = true;
                vehicle_abort_station = Some(acc.spec.station_id.clone());
                vehicle_elapsed_ms = vehicle_elapsed_ms.max(acc.spec.end_offset_ms);
                aborted_at_run = Some(run_idx);
                aborted_at_station = Some(acc.spec.station_id.clone());
                abort_reason = Some(format!(
                    "Diễn tập vượt ngưỡng dung sai tại trạm {} ({}): đo={}, cho phép=[{}, {}]",
                    acc.spec.station_id,
                    acc.spec.name_vi,
                    breach_val,
                    acc.spec.min_acceptable,
                    acc.spec.max_acceptable
                ));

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
                let half_tol = (i128::from(acc.spec.max_acceptable)
                    - i128::from(acc.spec.min_acceptable))
                    / 2;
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
                total_out_of_tolerance = total_out_of_tolerance.saturating_add(1);
            }
            vehicle_elapsed_ms = vehicle_elapsed_ms.max(acc.spec.end_offset_ms);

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

        let vehicle_status = if vehicle_aborted { "aborted" } else { "complete" };
        hasher.write_str(vehicle_status);
        let digest = hasher.finish_hex();

        match &reference_digest {
            None => reference_digest = Some(digest.clone()),
            Some(ref_d) if ref_d != &digest => {
                digest_mismatch_count = digest_mismatch_count.saturating_add(1);
            }
            Some(_) => {}
        }

        virtual_sim_time_ms = virtual_sim_time_ms.saturating_add(vehicle_elapsed_ms);

        let keep_sample = run_idx < 5 || run_idx + 1 == runs || vehicle_aborted;
        if keep_sample {
            sample_vehicles.push(json!({
                "runIndex": run_idx,
                "status": vehicle_status,
                "stateDigest": digest,
                "simTimeMs": vehicle_elapsed_ms,
                "abortedAtStation": vehicle_abort_station,
            }));
        }

        if vehicle_aborted {
            let reason_text = abort_reason
                .clone()
                .unwrap_or_else(|| "Dây chuyền dừng khẩn cấp.".to_owned());
            packml.transition(PackMlState::Aborting, virtual_sim_time_ms, reason_text.clone())?;
            packml.transition(PackMlState::Aborted, virtual_sim_time_ms, reason_text)?;
            break;
        }

        completed_vehicles = completed_vehicles.saturating_add(1);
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

    let status_str = if aborted_at_station.is_some() {
        "aborted"
    } else {
        "complete"
    };

    let within_tolerance_all_runs = aborted_at_station.is_none() && total_out_of_tolerance == 0;
    let zero_drift_verified = aborted_at_station.is_none()
        && completed_vehicles == runs
        && max_repeatability_error == 0
        && max_error_from_target == 0
        && digest_mismatch_count == 0
        && total_out_of_tolerance == 0;

    let station_summaries: Vec<Value> = accumulators.iter().map(StationAccumulator::to_json).collect();
    let shops = build_shops_summary(&schedule.ordered_stations);

    Ok(json!({
        "pipelineId": AUTOMOTIVE_PIPELINE_ID,
        "nameVi": AUTOMOTIVE_PIPELINE_NAME_VI,
        "status": status_str,
        "packmlState": packml.state(),
        "packmlTransitions": packml.transitions(),
        "mode": mode.as_str(),
        "requestedRuns": runs,
        "completedVehicles": completed_vehicles,
        "maxRepeatabilityError": max_repeatability_error,
        "zeroDriftVerified": zero_drift_verified,
        "outOfToleranceCount": total_out_of_tolerance,
        "withinToleranceAllRuns": within_tolerance_all_runs,
        "referenceDigest": reference_digest.unwrap_or_else(|| "0x0000000000000000".to_owned()),
        "digestMismatchCount": digest_mismatch_count,
        "criticalPathCycleTimeMs": schedule.critical_path_cycle_time_ms,
        "virtualSimTimeMs": virtual_sim_time_ms,
        "waveCount": schedule.waves.len(),
        "shops": shops,
        "waves": schedule.waves,
        "seed": seed,
        "effectiveDisturbanceLevel": effective_disturbance_level,
        "abortedAtRun": aborted_at_run,
        "abortedAtStation": aborted_at_station,
        "abortReason": abort_reason,
        "stationSummaries": station_summaries,
        "sampleVehicles": sample_vehicles,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_automotive_zero_drift_100_runs_exact_zero_error() {
        let res = run_automotive_batch(&json!({
            "runs": 100,
            "mode": "zero_drift",
            "seed": 42,
            "disturbanceLevel": 75
        }))
        .expect("zero_drift 100 runs must succeed");

        assert_eq!(res["status"], "complete");
        assert_eq!(res["packmlState"], "Complete");
        assert_eq!(res["requestedRuns"], 100);
        assert_eq!(res["completedVehicles"], 100);
        assert_eq!(res["effectiveDisturbanceLevel"], 0);
        assert_eq!(res["maxRepeatabilityError"], 0);
        assert_eq!(res["digestMismatchCount"], 0);
        assert_eq!(res["zeroDriftVerified"], true);
        assert_eq!(res["withinToleranceAllRuns"], true);
        assert_eq!(res["outOfToleranceCount"], 0);
        assert_eq!(res["criticalPathCycleTimeMs"], 37300);
        assert_eq!(res["virtualSimTimeMs"], 3_730_000);
        let digest = res["referenceDigest"].as_str().unwrap();
        assert!(digest.starts_with("0x") && digest.len() == 18);

        let summaries = res["stationSummaries"].as_array().unwrap();
        assert_eq!(summaries.len(), 18);
        for st in summaries {
            assert_eq!(st["executions"], 100);
            assert_eq!(st["maxAbsError"], 0);
            assert_eq!(st["maxCorrectionSteps"], 0);
            assert_eq!(st["status"], "passed");
            assert_eq!(st["lastMeasured"], st["targetValue"]);
            assert_eq!(st["minMeasured"], st["targetValue"]);
            assert_eq!(st["maxMeasured"], st["targetValue"]);
        }

        // Repeat with another run to prove determinism across batches
        let res2 = run_automotive_batch(&json!({
            "runs": 100,
            "mode": "zero_drift",
            "seed": 999
        }))
        .unwrap();
        assert_eq!(res["referenceDigest"], res2["referenceDigest"]);
    }

    #[test]
    fn test_automotive_closed_loop_tolerance_100_runs_all_within_bounds() {
        let res = run_automotive_batch(&json!({
            "runs": 100,
            "mode": "tolerance_controlled",
            "seed": 42,
            "disturbanceLevel": 100
        }))
        .expect("tolerance_controlled 100 runs must converge within bounds");

        assert_eq!(res["status"], "complete");
        assert_eq!(res["packmlState"], "Complete");
        assert_eq!(res["completedVehicles"], 100);
        assert_eq!(res["outOfToleranceCount"], 0);
        assert_eq!(res["withinToleranceAllRuns"], true);
        assert_eq!(res["zeroDriftVerified"], false);

        let summaries = res["stationSummaries"].as_array().unwrap();
        assert_eq!(summaries.len(), 18);
        let mut total_steps: u64 = 0;
        for st in summaries {
            let min_acc = st["minAcceptable"].as_i64().unwrap();
            let max_acc = st["maxAcceptable"].as_i64().unwrap();
            let min_m = st["minMeasured"].as_i64().unwrap();
            let max_m = st["maxMeasured"].as_i64().unwrap();
            assert!(
                min_m >= min_acc && max_m <= max_acc,
                "Station {} breached [{min_acc}, {max_acc}]: got [{min_m}, {max_m}]",
                st["stationId"]
            );
            assert_eq!(st["outOfToleranceCount"], 0);
            assert_eq!(st["status"], "passed");
            total_steps += st["maxCorrectionSteps"].as_u64().unwrap();
        }
        assert!(total_steps > 0, "PI feedback should engage under disturbanceLevel=100");
    }

    #[test]
    fn test_automotive_dag_parallel_waves_and_marriage_barrier() {
        let blueprint = automotive_blueprint_value().unwrap();
        assert_eq!(blueprint["pipelineId"], "automotive_factory_v1");
        assert_eq!(blueprint["criticalPathCycleTimeMs"], 37300);
        assert_eq!(blueprint["nominalSumCycleTimeMs"], 45000);
        assert_eq!(blueprint["waveCount"], 15);
        assert_eq!(blueprint["shops"].as_array().unwrap().len(), 6);

        let stations = blueprint["stations"].as_array().unwrap();
        assert_eq!(stations.len(), 18);

        let waves = blueprint["waves"].as_array().unwrap();
        assert_eq!(waves[0]["stationIds"], json!(["ST-01", "ST-09"]));
        assert_eq!(waves[1]["stationIds"], json!(["ST-02", "ST-10"]));
        assert_eq!(waves[2]["stationIds"], json!(["ST-03", "ST-11"]));

        let find_wave = |id: &str| -> usize {
            stations
                .iter()
                .find(|s| s["stationId"] == id)
                .unwrap()["wave"]
                .as_u64()
                .unwrap() as usize
        };
        let w_st11 = find_wave("ST-11");
        let w_st12 = find_wave("ST-12");
        let w_st13 = find_wave("ST-13");
        assert_eq!(w_st11, 2);
        assert_eq!(w_st12, 8);
        assert_eq!(w_st13, 9);
        assert!(w_st13 > w_st11.max(w_st12));
    }

    #[test]
    fn test_automotive_estop_and_tolerance_fault_injection_abort_cleanly() {
        let estop_res = run_automotive_batch(&json!({
            "runs": 10,
            "mode": "zero_drift",
            "faultInjection": {
                "type": "estop",
                "stationId": "ST-13",
                "runIndex": 0
            }
        }))
        .unwrap();

        assert_eq!(estop_res["status"], "aborted");
        assert_eq!(estop_res["packmlState"], "Aborted");
        assert_eq!(estop_res["completedVehicles"], 0);
        assert_eq!(estop_res["abortedAtStation"], "ST-13");
        assert_eq!(estop_res["withinToleranceAllRuns"], false);
        assert_eq!(estop_res["zeroDriftVerified"], false);

        let summaries = estop_res["stationSummaries"].as_array().unwrap();
        for st in summaries {
            let sid = st["stationId"].as_str().unwrap();
            if sid == "ST-13" {
                assert_eq!(st["status"], "aborted");
                assert_eq!(st["executions"], 1);
            } else if matches!(sid, "ST-14" | "ST-15" | "ST-16" | "ST-17" | "ST-18") {
                assert_eq!(st["status"], "skipped");
                assert_eq!(st["executions"], 0);
                assert!(st["lastMeasured"].is_null());
            } else {
                assert_eq!(st["status"], "passed");
                assert_eq!(st["executions"], 1);
            }
        }

        let tol_res = run_automotive_batch(&json!({
            "runs": 5,
            "mode": "tolerance_controlled",
            "faultInjection": {
                "type": "tolerance_breach",
                "stationId": "ST-04",
                "runIndex": 0
            }
        }))
        .unwrap();
        assert_eq!(tol_res["status"], "aborted");
        assert_eq!(tol_res["packmlState"], "Aborted");
        assert_eq!(tol_res["abortedAtStation"], "ST-04");
        assert!(tol_res["outOfToleranceCount"].as_u64().unwrap() >= 1);
        for st in tol_res["stationSummaries"].as_array().unwrap() {
            let sid = st["stationId"].as_str().unwrap();
            if matches!(
                sid,
                "ST-05" | "ST-06" | "ST-07" | "ST-08" | "ST-12" | "ST-13" | "ST-14" | "ST-15" | "ST-16" | "ST-17" | "ST-18"
            ) {
                assert_eq!(st["status"], "skipped");
                assert_eq!(st["executions"], 0);
            }
        }
    }

    #[test]
    fn test_dag_cycle_detection_rejects_circular_dependencies() {
        let mut specs = automotive_factory_v1();
        specs[0].depends_on.push("ST-18".to_owned());
        let err = plan_dag_waves(&specs).unwrap_err();
        assert_eq!(err.code, "invalid_dag_cycle");

        let batch_err = run_automotive_batch(&json!({
            "runs": 5,
            "faultInjection": { "type": "dag_cycle" }
        }))
        .unwrap_err();
        assert_eq!(batch_err.code, "invalid_dag_cycle");

        // Also validate empty, duplicate, and unknown dependencies
        assert!(plan_dag_waves(&[]).is_err());

        let mut dup = automotive_factory_v1();
        let clone_first = dup[0].clone();
        dup.push(clone_first);
        assert!(plan_dag_waves(&dup).is_err());

        let mut unknown = automotive_factory_v1();
        unknown[0].depends_on.push("ST-999".to_owned());
        assert!(plan_dag_waves(&unknown).is_err());
    }

    #[test]
    fn test_packml_hold_and_pi_exhaustive_asymmetric_bounds() {
        let mut fsm = PackMlMachine::new();
        fsm.transition(PackMlState::Starting, 0, "start").unwrap();
        fsm.transition(PackMlState::Execute, 0, "run").unwrap();
        fsm.transition(PackMlState::Holding, 100, "pause").unwrap();
        fsm.transition(PackMlState::Held, 150, "held").unwrap();
        fsm.transition(PackMlState::UnHolding, 200, "resume").unwrap();
        fsm.transition(PackMlState::Execute, 250, "resumed").unwrap();
        fsm.transition(PackMlState::Completing, 500, "done").unwrap();
        fsm.transition(PackMlState::Complete, 550, "complete").unwrap();
        assert_eq!(fsm.state(), PackMlState::Complete);
        assert_eq!(fsm.transitions().len(), 8);

        // Exhaustively verify PI convergence on asymmetric [0, 0], [0, 10], and large disturbances
        for d in -2000..=2000 {
            let (m18, _) = run_integer_pi_controller(0, 0, 0, d);
            assert_eq!(m18, 0);
            let (m16, _) = run_integer_pi_controller(0, 0, 10, d);
            assert!((0..=10).contains(&m16));
            let (m17, _) = run_integer_pi_controller(2, 0, 10, d);
            assert!((0..=10).contains(&m17));
        }

        // Stress test 1000 runs at max disturbanceLevel=100 including seed=0
        let stress = run_automotive_batch(&json!({
            "runs": 1000,
            "mode": "tolerance_controlled",
            "seed": 0,
            "disturbanceLevel": 100
        }))
        .unwrap();
        assert_eq!(stress["completedVehicles"], 1000);
        assert_eq!(stress["outOfToleranceCount"], 0);
        assert_eq!(stress["withinToleranceAllRuns"], true);
    }
}
