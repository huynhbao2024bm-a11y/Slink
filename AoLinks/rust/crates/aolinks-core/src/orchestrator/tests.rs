use super::*;
use serde_json::json;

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
    assert_eq!(res["oeeBps"], 10_000);
    assert_eq!(res["availabilityBps"], 10_000);
    assert_eq!(res["qualityBps"], 10_000);
    assert_eq!(res["bottleneckStationId"], "ST-04");
    assert_eq!(res["bottleneckShopId"], "SHOP-BIW");
    assert_eq!(res["shopMetrics"].as_array().unwrap().len(), 6);
    let digest = res["referenceDigest"].as_str().unwrap();
    assert!(digest.starts_with("0x") && digest.len() == 18);

    // Determinism across seeds in zero_drift mode
    let res2 = run_automotive_batch(&json!({
        "runs": 10,
        "mode": "zero_drift",
        "seed": 999
    }))
    .unwrap();
    assert_eq!(res2["referenceDigest"], res["referenceDigest"]);
}

#[test]
fn test_automotive_closed_loop_tolerance_100_runs_all_within_bounds() {
    let res = run_automotive_batch(&json!({
        "runs": 100,
        "mode": "tolerance_controlled",
        "seed": 42,
        "disturbanceLevel": 50
    }))
    .expect("tolerance_controlled 100 runs must succeed");

    assert_eq!(res["status"], "complete");
    assert_eq!(res["packmlState"], "Complete");
    assert_eq!(res["completedVehicles"], 100);
    assert_eq!(res["withinToleranceAllRuns"], true);
    assert_eq!(res["outOfToleranceCount"], 0);

    let summaries = res["stationSummaries"].as_array().unwrap();
    assert_eq!(summaries.len(), 18);
    for st in summaries {
        assert_eq!(st["status"], "passed");
        assert_eq!(st["executions"], 100);
        assert_eq!(st["outOfToleranceCount"], 0);
        let min_m = st["minMeasured"].as_i64().unwrap();
        let max_m = st["maxMeasured"].as_i64().unwrap();
        let min_a = st["minAcceptable"].as_i64().unwrap();
        let max_a = st["maxAcceptable"].as_i64().unwrap();
        assert!(min_m >= min_a && max_m <= max_a);
    }
}

#[test]
fn test_automotive_dag_parallel_waves_and_marriage_barrier() {
    let blueprint = automotive_blueprint_value().unwrap();
    let stations = blueprint["stations"].as_array().unwrap();
    assert_eq!(stations.len(), 18);
    assert_eq!(blueprint["shops"].as_array().unwrap().len(), 6);

    let find_st = |id: &str| stations.iter().find(|s| s["stationId"] == id).unwrap();
    assert_eq!(find_st("ST-01")["wave"], 0);
    assert_eq!(find_st("ST-09")["wave"], 0);
    assert_eq!(find_st("ST-11")["wave"], 2);
    assert_eq!(find_st("ST-12")["wave"], 8);
    assert_eq!(find_st("ST-13")["wave"], 9);
    assert_eq!(find_st("ST-18")["wave"], 14);
    assert_eq!(blueprint["criticalPathCycleTimeMs"], 37300);
}

#[test]
fn test_automotive_estop_and_tolerance_fault_injection_abort_cleanly() {
    let estop_res = run_automotive_batch(&json!({
        "runs": 10,
        "mode": "zero_drift",
        "faultInjection": {
            "type": "estop",
            "stationId": "ST-13",
            "runIndex": 2
        }
    }))
    .unwrap();

    assert_eq!(estop_res["status"], "aborted");
    assert_eq!(estop_res["packmlState"], "Aborted");
    assert_eq!(estop_res["completedVehicles"], 2);
    assert_eq!(estop_res["abortedAtRun"], 2);
    assert_eq!(estop_res["abortedAtStation"], "ST-13");

    let summaries = estop_res["stationSummaries"].as_array().unwrap();
    let st13 = summaries
        .iter()
        .find(|s| s["stationId"] == "ST-13")
        .unwrap();
    assert_eq!(st13["status"], "aborted");
    assert_eq!(st13["executions"], 3);
    let st14 = summaries
        .iter()
        .find(|s| s["stationId"] == "ST-14")
        .unwrap();
    assert_eq!(st14["status"], "skipped");
    assert_eq!(st14["executions"], 2);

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
    assert_eq!(tol_res["completedVehicles"], 0);
    assert_eq!(tol_res["abortedAtStation"], "ST-04");
    assert_eq!(tol_res["outOfToleranceCount"], 1);
    assert_eq!(tol_res["withinToleranceAllRuns"], false);
}

#[test]
fn test_dag_cycle_detection_rejects_circular_dependencies() {
    let err = run_automotive_batch(&json!({
        "runs": 5,
        "mode": "zero_drift",
        "faultInjection": { "type": "dag_cycle" }
    }))
    .unwrap_err();
    assert_eq!(err.code, "invalid_dag_cycle");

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
    fsm.transition(PackMlState::UnHolding, 200, "resume")
        .unwrap();
    fsm.transition(PackMlState::Execute, 250, "resumed")
        .unwrap();
    fsm.transition(PackMlState::Completing, 500, "done")
        .unwrap();
    fsm.transition(PackMlState::Complete, 550, "complete")
        .unwrap();
    assert_eq!(fsm.state(), PackMlState::Complete);
    assert_eq!(fsm.transitions().len(), 8);

    for d in -2000..=2000 {
        let (m18, _) = run_integer_pi_controller(0, 0, 0, d);
        assert_eq!(m18, 0);
        let (m16, _) = run_integer_pi_controller(0, 0, 10, d);
        assert!((0..=10).contains(&m16));
        let (m17, _) = run_integer_pi_controller(2, 0, 10, d);
        assert!((0..=10).contains(&m17));
    }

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

#[test]
fn test_custom_dag_orchestration_zero_drift_tolerance_and_strict_validation() {
    let custom_line = json!({
        "pipelineId": "battery-pack-cell-v1",
        "nameVi": "Dây chuyền Đóng gói Cell Pin Công nghiệp",
        "runs": 50,
        "mode": "zero_drift",
        "stations": [
            {
                "stationId": "CELL-01",
                "shopId": "SHOP-PREP",
                "nameVi": "Phân loại nội trở Cell",
                "metricName": "internal_resistance_mohm",
                "unit": "mΩ",
                "targetValue": 18,
                "minAcceptable": 16,
                "maxAcceptable": 20,
                "dependsOn": [],
                "cycleTimeMs": 500
            },
            {
                "stationId": "CELL-02",
                "shopId": "SHOP-PREP",
                "nameVi": "Kiểm tra điện áp OCV",
                "metricName": "ocv_mv",
                "unit": "mV",
                "targetValue": 3650,
                "minAcceptable": 3640,
                "maxAcceptable": 3660,
                "dependsOn": [],
                "cycleTimeMs": 700
            },
            {
                "stationId": "PACK-03",
                "shopId": "SHOP-WELD",
                "nameVi": "Hàn Laser Busbar Hợp nhất",
                "metricName": "weld_depth_um",
                "unit": "µm",
                "targetValue": 450,
                "minAcceptable": 430,
                "maxAcceptable": 470,
                "dependsOn": ["CELL-01", "CELL-02"],
                "cycleTimeMs": 1200
            }
        ]
    });

    let zero_res = run_custom_dag_batch(&custom_line).unwrap();
    assert_eq!(zero_res["pipelineId"], "battery-pack-cell-v1");
    assert_eq!(zero_res["status"], "complete");
    assert_eq!(zero_res["packmlState"], "Complete");
    assert_eq!(zero_res["completedVehicles"], 50);
    assert_eq!(zero_res["maxRepeatabilityError"], 0);
    assert_eq!(zero_res["zeroDriftVerified"], true);
    assert_eq!(zero_res["criticalPathCycleTimeMs"], 1900);
    assert_eq!(zero_res["waveCount"], 2);

    let mut tol_line = custom_line.clone();
    tol_line["mode"] = json!("tolerance_controlled");
    tol_line["disturbanceLevel"] = json!(100);
    let tol_res = run_custom_dag_batch(&tol_line).unwrap();
    assert_eq!(tol_res["withinToleranceAllRuns"], true);
    assert_eq!(tol_res["outOfToleranceCount"], 0);

    // Invalid optional cycleTimeMs = 0 MUST fail strictly instead of silent fallback
    let mut bad_cycle = custom_line.clone();
    bad_cycle["stations"][0]["cycleTimeMs"] = json!(0);
    assert_eq!(
        run_custom_dag_batch(&bad_cycle).unwrap_err().code,
        "invalid_parameter"
    );

    // Invalid shopId identifier MUST fail strictly
    let mut bad_shop = custom_line.clone();
    bad_shop["stations"][0]["shopId"] = json!("bad shop!");
    assert_eq!(
        run_custom_dag_batch(&bad_shop).unwrap_err().code,
        "invalid_parameter"
    );

    // Target outside bounds fails strictly
    let mut bad_target = custom_line.clone();
    bad_target["stations"][0]["targetValue"] = json!(99);
    assert_eq!(
        run_custom_dag_batch(&bad_target).unwrap_err().code,
        "invalid_parameter"
    );

    // Cyclic custom DAG fails with invalid_dag_cycle
    let mut cyclic = custom_line.clone();
    cyclic["stations"][0]["dependsOn"] = json!(["PACK-03"]);
    assert_eq!(
        run_custom_dag_batch(&cyclic).unwrap_err().code,
        "invalid_dag_cycle"
    );
}
