use super::{DagSchedule, StationSpec, build_shops_summary, plan_dag_waves};
use crate::DispatchError;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::OnceLock;

pub const AUTOMOTIVE_PIPELINE_ID: &str = "automotive_factory_v1";
pub const AUTOMOTIVE_PIPELINE_NAME_VI: &str =
    "Dây chuyền Sản xuất Ô tô Toàn trình (6 Phân xưởng · 18 Trạm)";

static AUTOMOTIVE_SCHEDULE_CACHE: OnceLock<DagSchedule> = OnceLock::new();
static AUTOMOTIVE_BLUEPRINT_CACHE: OnceLock<Value> = OnceLock::new();

pub fn shop_name_for(shop_id: &str) -> &'static str {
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

/// Returns the canonical 6-shop, 18-station automotive assembly blueprint.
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

/// Returns the process-cached topological schedule for `automotive_factory_v1`.
pub fn cached_automotive_schedule() -> Result<&'static DagSchedule, DispatchError> {
    if let Some(schedule) = AUTOMOTIVE_SCHEDULE_CACHE.get() {
        return Ok(schedule);
    }
    let computed = plan_dag_waves(&automotive_factory_v1())?;
    let _ = AUTOMOTIVE_SCHEDULE_CACHE.set(computed);
    AUTOMOTIVE_SCHEDULE_CACHE
        .get()
        .ok_or_else(|| DispatchError::invalid("Không thể khởi tạo lịch DAG ô tô."))
}

/// Serializes the scheduled automotive factory blueprint payload (cached per process).
pub fn automotive_blueprint_value() -> Result<Value, DispatchError> {
    if let Some(cached) = AUTOMOTIVE_BLUEPRINT_CACHE.get() {
        return Ok(cached.clone());
    }
    let schedule = cached_automotive_schedule()?;
    let shops = build_shops_summary(&schedule.ordered_stations);
    let val = json!({
        "pipelineId": AUTOMOTIVE_PIPELINE_ID,
        "nameVi": AUTOMOTIVE_PIPELINE_NAME_VI,
        "criticalPathCycleTimeMs": schedule.critical_path_cycle_time_ms,
        "nominalSumCycleTimeMs": schedule.nominal_sum_cycle_time_ms,
        "waveCount": schedule.waves.len(),
        "shops": shops,
        "waves": schedule.waves,
        "stations": schedule.ordered_stations,
    });
    let _ = AUTOMOTIVE_BLUEPRINT_CACHE.set(val.clone());
    Ok(val)
}
